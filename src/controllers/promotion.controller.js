// src/controllers/promotion.controller.js
import asyncHandler from 'express-async-handler';
import Promotion from '../models/Promotion.js';
import TopBarSlide from '../models/TopBarSlide.js';
import ApiError from '../utils/apiError.js';
import sendResponse from '../utils/apiResponse.js';
import ApiFeatures from '../utils/apiFeatures.js';
import { getActivePromotions } from '../utils/promotions.js';

const EDITABLE_FIELDS = [
  'type',
  'nameEn',
  'nameAr',
  'buyQuantity',
  'freeQuantity',
  'minSubtotal',
  'discountPercent',
  'scope',
  'products',
  'categories',
  'startDate',
  'endDate',
  'isActive',
  'showBanner',
];

const pickEditable = (body) =>
  Object.fromEntries(EDITABLE_FIELDS.filter((key) => body[key] !== undefined).map((key) => [key, body[key]]));

/**
 * @desc    Promotions live right now (storefront banner, cart drawer countdown)
 * @route   GET /api/v1/promotions/active
 * @access  Public
 */
export const getActivePromotionsHandler = asyncHandler(async (req, res) => {
  const active = await getActivePromotions();
  sendResponse(res, {
    message: 'Active promotions retrieved successfully',
    data: active.all.map((p) => ({
      _id: p._id,
      type: p.type,
      nameEn: p.nameEn,
      nameAr: p.nameAr,
      buyQuantity: p.buyQuantity,
      freeQuantity: p.freeQuantity,
      minSubtotal: p.minSubtotal,
      discountPercent: p.discountPercent ?? null,
      scope: p.scope ?? 'all',
      startDate: p.startDate,
      endDate: p.endDate,
      showBanner: p.showBanner !== false,
    })),
  });
});

/** @route GET /api/v1/promotions @access Admin */
export const getPromotions = asyncHandler(async (req, res) => {
  const features = new ApiFeatures(Promotion.find(), req.query).filter().sort().limitFields();
  await features.paginate();
  const data = await features.mongooseQuery.lean();
  sendResponse(res, {
    message: 'Promotions retrieved successfully',
    data,
    pagination: { ...features.getPaginationResult(), results: data.length },
  });
});

/** @route GET /api/v1/promotions/:id @access Admin */
export const getPromotion = asyncHandler(async (req, res, next) => {
  const promotion = await Promotion.findById(req.params.id).lean();
  if (!promotion) return next(new ApiError(`No promotion found with id: ${req.params.id}`, 404));
  sendResponse(res, { message: 'Promotion retrieved successfully', data: promotion });
});

/** @route POST /api/v1/promotions @access Admin */
export const createPromotion = asyncHandler(async (req, res) => {
  const promotion = await Promotion.create({ ...pickEditable(req.body), createdBy: req.user._id });
  sendResponse(res, { statusCode: 201, message: 'Promotion created successfully', data: promotion });
});

/** @route PUT /api/v1/promotions/:id @access Admin */
export const updatePromotion = asyncHandler(async (req, res, next) => {
  const promotion = await Promotion.findById(req.params.id);
  if (!promotion) return next(new ApiError(`No promotion found with id: ${req.params.id}`, 404));
  promotion.set(pickEditable(req.body));
  await promotion.save(); // runs the pre-validate rule checks
  sendResponse(res, { message: 'Promotion updated successfully', data: promotion });
});

/** @route DELETE /api/v1/promotions/:id @access Admin */
export const deletePromotion = asyncHandler(async (req, res, next) => {
  const promotion = await Promotion.findByIdAndDelete(req.params.id);
  if (!promotion) return next(new ApiError(`No promotion found with id: ${req.params.id}`, 404));
  await TopBarSlide.deleteMany({ source: 'promotion', ref: promotion._id });
  sendResponse(res, { message: 'Promotion deleted successfully', data: null });
});
