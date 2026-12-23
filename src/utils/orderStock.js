// src/utils/orderStock.js
//
// Stock for orders that end without the goods staying with the customer. `cancelOrder` and a
// refunded return request already give stock back; a status set by hand (orders page, manual
// carrier) or by the carrier sync did not. Each order gives its stock back once at most:
// `Order.stockReturnedAt` marks it, and quantities a refunded return already put back are left out.
import Order from '../models/Order.js';
import ReturnRequest from '../models/ReturnRequest.js';
import { giveBackStock } from './stock.js';
import logger from '../config/logger.js';

/** Order states where the goods are back with us (or never left). */
export const STOCK_BACK_STATUSES = new Set(['cancelled', 'returned']);

/**
 * Give back the order's stock when it moves into cancelled/returned from a live state.
 * Safe to call more than once and from any path; never throws (logs instead).
 */
export const returnOrderStock = async (orderId, previousStatus) => {
  try {
    if (STOCK_BACK_STATUSES.has(previousStatus)) return false;
    const order = await Order.findOneAndUpdate(
      { _id: orderId, stockReturnedAt: null, orderStatus: { $in: [...STOCK_BACK_STATUSES] } },
      { $set: { stockReturnedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!order) return false;
    // PR orders never took store stock: their units go back to PR stock by computation.
    if (order.pr) return false;

    const restocked = await ReturnRequest.find({ order: order._id, restocked: true }, { items: 1 }).lean();
    const alreadyBack = {};
    for (const ret of restocked) {
      for (const line of ret.items) {
        const key = String(line.orderItemId);
        alreadyBack[key] = (alreadyBack[key] || 0) + line.quantity;
      }
    }
    const lines = order.items
      .map((item) => ({ product: item.product, bundle: item.bundle, quantity: item.quantity - (alreadyBack[String(item._id)] || 0) }))
      .filter((line) => line.quantity > 0);
    await giveBackStock(lines);
    return true;
  } catch (error) {
    logger.error(`Order stock return failed for ${orderId}: ${error.message}`);
    return false;
  }
};
