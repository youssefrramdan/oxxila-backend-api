// src/controllers/faq.controller.js
import asyncHandler from 'express-async-handler';
import FAQ from '../models/FAQ.js';
import Product from '../models/Product.js';
import ApiError from '../utils/apiError.js';
import sendResponse from '../utils/apiResponse.js';
import sendEmail from '../utils/email.js';
import askSpecialistTemplate from '../utils/emailTemplates/askSpecialistTemplate.js';
import { getLivePriceAfterDiscount } from '../utils/productOffer.js';
import {
  attachAuditToDoc,
  logAdminCreate,
  logAdminDelete,
  logAdminUpdate,
  stampAuditFields,
} from '../utils/adminActivity.js';
import { formatFaqActivityLabel } from '../utils/adminActivityLabels.js';

const faqActivityLabel = async (faq) => {
  const product = await Product.findById(faq.product).select('name').lean();
  return formatFaqActivityLabel(faq, product);
};

// @desc    Get all active FAQs for a product
// @route   GET /api/v1/products/:productId/faqs
// @access  Public
export const getProductFaqs = asyncHandler(async (req, res, next) => {
  const { productId } = req.params;

  const product = await Product.findById(productId).select('_id');
  if (!product) return next(new ApiError(`No product found with id: ${productId}`, 404));

  const faqs = await FAQ.find({ product: productId, isActive: true }).sort({ createdAt: -1 }).lean();

  sendResponse(res, {
    message: 'FAQs retrieved successfully',
    data: faqs,
  });
});

// @desc    List FAQs for the dashboard (active and hidden), optionally for one product
// @route   GET /api/v1/faqs?product=<id>
// @access  Admin
export const getAdminFaqs = asyncHandler(async (req, res, next) => {
  const filter = {};
  const productId = typeof req.query.product === 'string' ? req.query.product.trim() : '';
  if (productId) {
    if (!/^[a-f\d]{24}$/i.test(productId)) return next(new ApiError('Invalid product id', 400));
    filter.product = productId;
  }

  const faqs = await FAQ.find(filter)
    .sort({ updatedAt: -1 })
    .limit(1000)
    .populate('product', 'name')
    .lean();

  sendResponse(res, {
    message: 'FAQs retrieved successfully',
    data: faqs,
  });
});

// @desc    Create FAQ for a product
// @route   POST /api/v1/products/:productId/faqs
// @access  Admin
export const createFaq = asyncHandler(async (req, res, next) => {
  const { productId } = req.params;

  const product = await Product.findById(productId).select('name');
  if (!product) return next(new ApiError(`No product found with id: ${productId}`, 404));

  const payload = {
    question: req.body.question,
    answer: req.body.answer,
    questionEn: req.body.questionEn ?? '',
    answerEn: req.body.answerEn ?? '',
    product: productId,
    ...(typeof req.body.isActive === 'boolean' ? { isActive: req.body.isActive } : {}),
  };
  stampAuditFields(payload, req, { isCreate: true });

  const faq = await FAQ.create(payload);
  const label = formatFaqActivityLabel(faq, product);
  logAdminCreate(req, {
    tab: 'products',
    resourceType: 'faq',
    doc: faq,
    resourceLabel: label,
    summary: `Created FAQ on "${product.name}": "${faq.question}"`,
  });

  sendResponse(res, {
    statusCode: 201,
    message: 'FAQ created successfully',
    data: attachAuditToDoc(faq),
  });
});

// @desc    Update FAQ
// @route   PUT /api/v1/faqs/:id
// @access  Admin
export const updateFaq = asyncHandler(async (req, res, next) => {
  const payload = {};
  if (req.body.question !== undefined) payload.question = req.body.question;
  if (req.body.answer !== undefined) payload.answer = req.body.answer;
  if (req.body.questionEn !== undefined) payload.questionEn = req.body.questionEn;
  if (req.body.answerEn !== undefined) payload.answerEn = req.body.answerEn;
  if (req.body.isActive !== undefined) payload.isActive = req.body.isActive;

  if (Object.keys(payload).length === 0) {
    return next(new ApiError('Provide at least one of: question, answer, isActive', 400));
  }

  const previous = await FAQ.findById(req.params.id).lean();
  if (!previous) return next(new ApiError(`No FAQ found with id: ${req.params.id}`, 404));

  stampAuditFields(payload, req);
  const faq = await FAQ.findByIdAndUpdate(req.params.id, payload, {
    new: true,
    runValidators: true,
  });

  const label = await faqActivityLabel(faq);
  logAdminUpdate(req, {
    tab: 'products',
    resourceType: 'faq',
    doc: faq,
    previous,
    resourceLabel: label,
  });

  sendResponse(res, { message: 'FAQ updated successfully', data: attachAuditToDoc(faq) });
});

// @desc    Delete FAQ
// @route   DELETE /api/v1/faqs/:id
// @access  Admin
export const deleteFaq = asyncHandler(async (req, res, next) => {
  const faq = await FAQ.findById(req.params.id);
  if (!faq) return next(new ApiError(`No FAQ found with id: ${req.params.id}`, 404));

  const label = await faqActivityLabel(faq);
  logAdminDelete(req, {
    tab: 'products',
    resourceType: 'faq',
    doc: faq,
    resourceLabel: label,
  });
  await faq.deleteOne();

  sendResponse(res, { message: 'FAQ deleted successfully' });
});

// @desc    User asks about a product — email sent to admin
// @route   POST /api/v1/products/:productId/faqs/ask
// @access  Private (user, admin)
export const askSpecialist = asyncHandler(async (req, res, next) => {
  const { productId } = req.params;
  const { question } = req.body;

  const adminEmail = process.env.SEED_ADMIN_EMAIL;
  if (!adminEmail) {
    return next(new ApiError('Specialist inquiries are not configured on the server', 503));
  }

  const product = await Product.findById(productId)
    .select('name slug images price priceAfterDiscount offerEndsAt stock description isActive brand category')
    .populate('brand', 'name')
    .populate('category', 'name');

  if (!product) return next(new ApiError(`No product found with id: ${productId}`, 404));
  if (!product.isActive) return next(new ApiError('Product is not available', 400));

  const images = product.images ?? [];
  const imageUrl = typeof images[0] === 'string' && /^https?:\/\//i.test(images[0]) ? images[0] : null;

  const descriptionPlain = String(product.description ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const descriptionExcerpt =
    descriptionPlain.length > 220 ? `${descriptionPlain.slice(0, 220)}…` : descriptionPlain;

  const { subject, html } = askSpecialistTemplate({
    productName: product.name,
    productSlug: product.slug,
    imageUrl,
    price: product.price,
    priceAfterDiscount: getLivePriceAfterDiscount(product),
    stock: product.stock,
    descriptionExcerpt: descriptionExcerpt || null,
    brandName: product.brand?.name ?? null,
    categoryName: product.category?.name ?? null,
    userQuestion: question,
  });

  try {
    await sendEmail({
      email: adminEmail,
      subject,
      html,
    });
  } catch {
    return next(new ApiError('Could not deliver your message. Please try again later.', 500));
  }

  sendResponse(res, {
    message: 'Your question has been sent. Our specialist will get back to you soon!',
  });
});
