// src/utils/returnValue.js — what returned goods were worth to the store.
const round = (value) => Math.round((Number(value) || 0) * 100) / 100;

/**
 * Money given back for returned lines: what was paid for the goods themselves. Shipping is never refunded, and the part
 * of the order paid with store credit is not money.
 */
export const refundOf = (order, items = []) => {
  const gross = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  if (!(order.subtotal > 0)) return round(gross);
  const paid = Math.max(0, order.totalPrice - (order.shippingPrice || 0));
  return round((Math.min(gross, order.subtotal) * paid) / order.subtotal);
};

/**
 * What the shopper paid for these returned lines: their price minus their share of the order's discount. Store credit
 * counts as paid here, unlike in `refundOf`, so a commission base can be cut by it.
 */
export const returnedValue = (order, items = []) => {
  const gross = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const subtotal = order.subtotal || 0;
  if (subtotal <= 0) return 0;
  const kept = Math.max(0, subtotal - (order.discountAmount || 0)) / subtotal;
  return round(Math.min(gross, subtotal) * kept);
};
