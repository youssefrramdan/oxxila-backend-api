// src/utils/stock.js
import Product from '../models/Product.js';
import ApiError from './apiError.js';

/** 409 with the product that ran out, so the storefront can say which one. */
export const outOfStockError = async (item, session) => {
  const product = await Product.findById(item.product).session(session ?? null).select('stock isActive name nameAr nameEn');
  const available = product?.isActive ? Math.max(0, product.stock ?? 0) : 0;
  const name = product?.nameEn || product?.name || item.nameEn || item.name;
  return new ApiError(`Not enough stock for "${name}"`, 409, {
    code: 'OUT_OF_STOCK',
    details: {
      productId: String(item.product),
      name,
      nameAr: product?.nameAr || item.nameAr || '',
      requested: item.quantity,
      available,
    },
  });
};

/** Put stock back (cancel, refund, released hold, failed checkout). */
export const giveBackStock = async (items, session) => {
  if (!items?.length) return;
  await Product.bulkWrite(
    items.map((item) => ({
      updateOne: {
        filter: { _id: item.product },
        update: { $inc: { stock: item.quantity, soldCount: -item.quantity } },
      },
    })),
    { session, ordered: false }
  );
};

/**
 * Take stock for every line or for none. Each line is one atomic conditional update
 * (`stock >= qty`), so two buyers can never both take the last unit. Without a
 * transaction (standalone Mongo in production) lines already taken are given back
 * when a later line runs short — nothing is lost.
 */
export const takeStock = async (items, session) => {
  if (!items?.length) return;
  const taken = [];
  try {
    for (const item of items) {
      const result = await Product.updateOne(
        { _id: item.product, isActive: true, stock: { $gte: item.quantity } },
        { $inc: { stock: -item.quantity, soldCount: item.quantity } },
        { session }
      );
      if (result.modifiedCount !== 1) throw await outOfStockError(item, session);
      taken.push(item);
    }
  } catch (err) {
    // Inside a transaction the abort undoes it; otherwise undo by hand.
    if (!session && taken.length) await giveBackStock(taken);
    throw err;
  }
};
