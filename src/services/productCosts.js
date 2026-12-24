// src/services/productCosts.js — what products cost the store, and the snapshot kept for each order.
import logger from '../config/logger.js';
import OrderCost from '../models/OrderCost.js';
import ProductCost from '../models/ProductCost.js';

const round = (value) => Math.round(value * 100) / 100;

/** Cost of one unit of an order line (pure): its own cost, or a bundle's parts added up. null when any of it is unknown. */
export const unitCostOf = (item, costs) => {
  const own = costs.get(String(item.product));
  if (own != null) return own;
  if (!item.bundle?.length) return null;
  const parts = item.bundle.map((part) => ({ cost: costs.get(String(part.product)), quantity: part.quantity }));
  return parts.some((part) => part.cost == null) ? null : round(parts.reduce((sum, part) => sum + part.cost * part.quantity, 0));
};

export const costsOf = async (productIds) =>
  new Map((await ProductCost.find({ product: { $in: productIds } }).select('product cost').lean()).map((row) => [String(row.product), row.cost]));

/** Keep today's costs for a new order. Never throws: an order is never lost over its cost. */
export const saveOrderCosts = async (order) => {
  try {
    const ids = order.items.flatMap((item) => [item.product, ...(item.bundle ?? []).map((part) => part.product)]);
    const costs = await costsOf(ids);
    const lines = order.items.map((item) => ({ item: item._id, product: item.product, quantity: item.quantity, unitCost: unitCostOf(item, costs) }));
    await OrderCost.updateOne({ order: order._id }, { $setOnInsert: { order: order._id, lines } }, { upsert: true });
  } catch (error) {
    logger.error(`Order cost snapshot failed for ${order?._id}: ${error.message}`);
  }
};
