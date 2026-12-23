// src/controllers/productExtras.controller.js: a product's bundle contents and videos.
import asyncHandler from 'express-async-handler';
import Product from '../models/Product.js';
import MediaFile from '../models/MediaFile.js';
import { inspectVideo, watchLink } from '../services/mediaLibrary.js';
import { absolute } from '../services/partners/content/storage.js';
import { MAX_VIDEOS, videoFilter, videoViews } from '../services/productVideos.js';
import { userHasPermission } from '../utils/adminRole.js';
import { logAdminUpdate, stampAuditFields } from '../utils/adminActivity.js';
import ApiError from '../utils/apiError.js';
import sendResponse from '../utils/apiResponse.js';
import { bundlePrices, setsAvailable } from '../utils/bundles.js';
import { productPopulate } from '../utils/populate/productPopulate.js';

export const BUNDLE_PART_FIELDS = 'name nameEn nameAr slug images price stock isActive';

const loadProduct = async (id) => {
  const product = await Product.findById(id);
  if (!product) throw new ApiError(`No product found with id: ${id}`, 404);
  return product;
};

/**
 * @desc    Set what a bundle holds and how it is priced. An empty list turns it back into a normal product.
 * @route   PUT /api/v1/products/:id/bundle  { items: [{ product, quantity }], price?, percent? }
 * @access  Private (admin)
 */
export const updateProductBundle = asyncHandler(async (req, res) => {
  const product = await loadProduct(req.params.id);
  const previous = product.toObject();
  const items = req.body.items.map((item) => ({ product: item.product, quantity: Number(item.quantity) }));

  if (!items.length) {
    product.set({ bundleItems: undefined, bundlePercent: null, bundleValue: null, isBundle: false, stock: previous.bundleItems?.length ? 0 : product.stock });
  } else {
    const ids = items.map((item) => String(item.product));
    if (new Set(ids).size !== ids.length) throw new ApiError('Each product can be in the bundle once; raise its quantity instead', 400);
    if (items.reduce((sum, item) => sum + item.quantity, 0) < 2) throw new ApiError('A bundle needs at least two pieces', 400);
    if (await Product.exists({ 'bundleItems.product': product._id })) {
      throw new ApiError('This product is part of another bundle, so it cannot become a bundle itself', 409);
    }
    const rows = await Product.find({ _id: { $in: ids } }).select('price stock isActive bundleItems').lean();
    if (rows.length !== ids.length) throw new ApiError('One of the chosen products no longer exists', 404);
    if (ids.includes(String(product._id)) || rows.some((row) => row.bundleItems?.length)) {
      throw new ApiError('A bundle can only hold single products', 400);
    }
    const parts = new Map(rows.map((row) => [String(row._id), row]));
    const bundlePercent = req.body.percent ? Number(req.body.percent) : null;
    const price = req.body.price === undefined || req.body.price === null ? product.price : Number(req.body.price);
    product.set({
      bundleItems: items,
      bundlePercent,
      isBundle: true,
      price,
      stock: setsAvailable(items, parts),
      ...bundlePrices({ bundleItems: items, bundlePercent }, parts),
    });
  }
  stampAuditFields(product, req);
  await product.save();
  logAdminUpdate(req, { tab: 'products', resourceType: 'product', doc: product, previous, summary: `Updated the bundle of "${product.name}"` });

  sendResponse(res, {
    message: 'Bundle updated successfully',
    data: await Product.findById(product._id).populate(productPopulate).populate('bundleItems.product', BUNDLE_PART_FIELDS),
  });
});

/**
 * @desc    Videos of a product, hidden ones included
 * @route   GET /api/v1/products/:id/videos
 * @access  Private (admin)
 */
export const getProductVideos = asyncHandler(async (req, res) => {
  const product = await loadProduct(req.params.id);
  sendResponse(res, { message: 'Product videos', data: await adminVideos(product) });
});

/** The team also sees hidden videos, which the public address refuses, so it gets signed ones. */
const adminVideos = async (product) =>
  (await videoViews(product.videos, { all: true })).map((video) => ({
    ...video,
    url: watchLink(video.file),
    poster: video.poster ? watchLink(video.file, 'poster') : null,
  }));

/** The chosen files must be videos of a library this person can open. */
const checkVideoFiles = async (req, ids) => {
  const files = await MediaFile.find(videoFilter(ids));
  if (files.length !== ids.length) throw new ApiError('One of the chosen videos is no longer in the library', 404);
  if (files.some((file) => file.kind === 'content') && !userHasPermission(req.user, 'partnerContent', 'read')) {
    throw new ApiError('You do not have permission to use partner videos', 403);
  }
  // Partner files are checked here for the first time.
  for (const file of files.filter((row) => row.kind === 'content')) {
    const { hevc } = await inspectVideo(absolute(file)).catch(() => ({ hevc: false }));
    if (hevc !== file.hevc) await MediaFile.updateOne({ _id: file._id }, { $set: { hevc } });
  }
};

/**
 * @desc    Save the list: order, titles, type, hidden or shown. A video left out stays in the library.
 * @route   PUT /api/v1/products/:id/videos  { videos: [{ file, kind, titleAr, titleEn, isVisible }] }
 * @access  Private (admin)
 */
export const updateProductVideos = asyncHandler(async (req, res) => {
  const product = await loadProduct(req.params.id);
  const previous = product.toObject();
  const videos = req.body.videos;
  const ids = videos.map((video) => String(video.file));
  if (new Set(ids).size !== ids.length) throw new ApiError('A video can be on a product once', 400);
  const before = new Set((previous.videos ?? []).map((video) => String(video.file)));
  await checkVideoFiles(req, ids.filter((id) => !before.has(id)));

  product.videos = videos.map(({ file, kind, titleAr, titleEn, isVisible }) => ({
    file,
    kind: kind ?? 'ugc',
    titleAr: titleAr ?? '',
    titleEn: titleEn ?? '',
    isVisible: isVisible !== false,
  }));
  stampAuditFields(product, req);
  await product.save();
  logAdminUpdate(req, { tab: 'products', resourceType: 'product', doc: product, previous, summary: `Updated the videos of "${product.name}"` });
  sendResponse(res, { message: 'Videos updated successfully', data: await adminVideos(product) });
});

/**
 * @desc    Put one library video on a product, after the ones it has
 * @route   POST /api/v1/products/:id/videos  { file, kind? }
 * @access  Private (admin)
 */
export const addProductVideo = asyncHandler(async (req, res) => {
  const product = await loadProduct(req.params.id);
  const { file, kind = 'ugc' } = req.body;
  if (product.videos?.some((video) => String(video.file) === file)) throw new ApiError('This video is already on the product', 409);
  await checkVideoFiles(req, [file]);
  // One write, so two uploads finishing together both land.
  const updated = await Product.findOneAndUpdate(
    { _id: product._id, 'videos.file': { $ne: file }, [`videos.${MAX_VIDEOS - 1}`]: { $exists: false } },
    { $push: { videos: { file, kind } }, $set: { updatedBy: req.user._id } },
    { returnDocument: 'after' }
  );
  if (!updated) throw new ApiError(`A product can have up to ${MAX_VIDEOS} videos`, 400);
  logAdminUpdate(req, { tab: 'products', resourceType: 'product', doc: updated, summary: `Added a video to "${updated.name}"` });
  sendResponse(res, { statusCode: 201, message: 'Video added to the product', data: await adminVideos(updated) });
});
