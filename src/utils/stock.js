// src/utils/stock.js
import Product from '../models/Product.js';
import ApiError from './apiError.js';
import { stockMoves, syncBundles } from './bundles.js';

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

const undo = (moves, session) =>
  Product.bulkWrite(
    moves.map((move) => ({
      updateOne: {
        filter: { _id: move.product },
        update: { $inc: { stock: move.stock, soldCount: -move.sold } },
      },
    })),
    { session, ordered: false }
  );

/** Put stock back (cancel, refund, released hold, failed checkout). A bundle line gives back its parts. */
export const giveBackStock = async (items, session) => {
  if (!items?.length) return;
  const moves = stockMoves(items);
  await undo(moves, session);
  await syncBundles(moves.map((move) => move.product), session);
};

/**
 * Take stock for every line or for none. Each product is one atomic conditional update
 * (`stock >= qty`), so two buyers can never both take the last unit. Without a
 * transaction (standalone Mongo in production) products already taken are given back
 * when a later one runs short — nothing is lost. A bundle line takes its parts.
 */
export const takeStock = async (items, session) => {
  if (!items?.length) return;
  const moves = stockMoves(items);
  const taken = [];
  try {
    for (const move of moves) {
      const result = await Product.updateOne(
        { _id: move.product, isActive: true, ...(move.stock ? { stock: { $gte: move.stock } } : {}) },
        { $inc: { stock: -move.stock, soldCount: move.sold } },
        { session }
      );
      if (result.modifiedCount !== 1) {
        const line = items.find((item) => String(item.product) === String(move.product));
        throw await outOfStockError({ ...(line?.toObject?.() ?? line), product: move.product, quantity: move.stock }, session);
      }
      taken.push(move);
    }
  } catch (err) {
    // Inside a transaction the abort undoes it; otherwise undo by hand.
    if (!session && taken.length) await undo(taken);
    throw err;
  }
  await syncBundles(moves.map((move) => move.product), session);
};
