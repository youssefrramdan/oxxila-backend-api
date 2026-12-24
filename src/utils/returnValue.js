// src/utils/returnValue.js — what returned goods were worth to the store.
const round = (value) => Math.round((Number(value) || 0) * 100) / 100;

/**
 * What the shopper paid for these returned lines: their price minus their share of the order's discount. Shipping and
 * store credit stay out of it, unlike `refundAmount` (the money given back), so a commission base can be cut by it.
 */
export const returnedValue = (order, items = []) => {
  const gross = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const subtotal = order.subtotal || 0;
  if (subtotal <= 0) return 0;
  const kept = Math.max(0, subtotal - (order.discountAmount || 0)) / subtotal;
  return round(Math.min(gross, subtotal) * kept);
};
