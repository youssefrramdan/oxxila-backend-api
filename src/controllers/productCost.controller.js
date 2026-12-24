// src/controllers/productCost.controller.js — product costs: only for admins with the "productCosts" permission.
import asyncHandler from 'express-async-handler';
import Product from '../models/Product.js';
import ProductCost from '../models/ProductCost.js';
import { diffFields, saveAdminActivity } from '../utils/adminActivity.js';
import ApiError from '../utils/apiError.js';
import sendResponse from '../utils/apiResponse.js';

/** @route GET /api/v1/products/:id/cost */
export const getProductCost = asyncHandler(async (req, res) => {
  const row = await ProductCost.findOne({ product: req.params.id }).populate('updatedBy', 'name').lean();
  sendResponse(res, { message: 'Product cost', data: { cost: row?.cost ?? null, updatedAt: row?.updatedAt ?? null, updatedBy: row?.updatedBy?.name ?? null } });
});

/** @route PUT /api/v1/products/:id/cost { cost } — null removes it. Orders already placed keep the cost they had. */
export const setProductCost = asyncHandler(async (req, res) => {
  const product = await Product.findById(req.params.id).select('name nameEn').lean();
  if (!product) throw new ApiError(`No product found with id: ${req.params.id}`, 404);
  const cost = req.body.cost === null ? null : Math.round(Number(req.body.cost) * 100) / 100;
  const before = await ProductCost.findOne({ product: product._id }).lean();
  const changes = diffFields({ cost: before?.cost }, { cost });
  if (changes) {
    if (cost === null) await ProductCost.deleteOne({ product: product._id });
    else await ProductCost.updateOne({ product: product._id }, { $set: { cost, updatedBy: req.user._id } }, { upsert: true });
    await saveAdminActivity(req, {
      tab: 'productCosts',
      action: 'update',
      resourceType: 'product',
      resourceId: product._id,
      resourceLabel: product.nameEn || product.name,
      summary: 'Changed a product cost',
      changes,
    });
  }
  sendResponse(res, { message: 'Saved', data: { cost } });
});
