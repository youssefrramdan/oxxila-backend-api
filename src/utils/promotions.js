// src/utils/promotions.js
import Promotion from '../models/Promotion.js';

const roundMoney = (n) => Math.round(n * 100) / 100;

/**
 * Live promotions right now — at most one per type (the most recently started wins when
 * an admin schedules overlapping ones).
 */
export const getActivePromotions = async (now = new Date()) => {
  const live = await Promotion.find({
    isActive: true,
    startDate: { $lte: now },
    endDate: { $gt: now },
  })
    .sort({ startDate: -1, createdAt: -1 })
    .lean();

  return {
    buyXGetY: live.find((promo) => promo.type === 'buyXGetY') ?? null,
    freeShipping: live.find((promo) => promo.type === 'freeShipping') ?? null,
  };
};

/**
 * Whole-store "buy X get Y": every complete group of (buy + free) units makes the cheapest
 * `free` units of the cart free. `lines` = [{ price, quantity }].
 */
export const computeBuyXGetYDiscount = (lines, promo) => {
  if (!promo?.buyQuantity || !promo?.freeQuantity) {
    return { discount: 0, freeUnits: 0, unitsToNextFree: null };
  }
  const groupSize = promo.buyQuantity + promo.freeQuantity;
  const unitPrices = [];
  for (const line of lines) {
    const quantity = Math.max(0, Math.floor(Number(line.quantity) || 0));
    for (let i = 0; i < quantity; i += 1) unitPrices.push(Number(line.price) || 0);
  }
  unitPrices.sort((a, b) => a - b);

  const totalUnits = unitPrices.length;
  const freeUnits = Math.floor(totalUnits / groupSize) * promo.freeQuantity;
  const discount = roundMoney(unitPrices.slice(0, freeUnits).reduce((sum, price) => sum + price, 0));
  const remainder = totalUnits % groupSize;
  // Units still needed before the next free unit kicks in (shown as "add N more").
  const unitsToNextFree = remainder === 0 && totalUnits > 0 ? groupSize : groupSize - remainder;

  return { discount, freeUnits, unitsToNextFree };
};

/**
 * Promotion totals for a priced cart.
 * @param lines            [{ price, quantity }]
 * @param subtotal         sum of lines
 * @param otherDiscount    coupon discount already applied (counts toward the free-shipping threshold)
 */
export const evaluatePromotions = (active, { lines, subtotal, otherDiscount = 0 }) => {
  const bxgy = active?.buyXGetY ? computeBuyXGetYDiscount(lines, active.buyXGetY) : null;
  // Coupon + promo can never exceed the merchandise subtotal.
  const promotionDiscount = bxgy
    ? roundMoney(Math.min(bxgy.discount, Math.max(0, subtotal - otherDiscount)))
    : 0;
  const merchandiseTotal = roundMoney(Math.max(0, subtotal - otherDiscount - promotionDiscount));

  const shippingPromo = active?.freeShipping ?? null;
  const freeShippingQualifies = Boolean(shippingPromo) && merchandiseTotal >= shippingPromo.minSubtotal;

  return {
    promotionDiscount,
    freeShipping: freeShippingQualifies,
    summary: {
      buyXGetY: active?.buyXGetY
        ? {
            _id: active.buyXGetY._id,
            nameEn: active.buyXGetY.nameEn,
            nameAr: active.buyXGetY.nameAr,
            buyQuantity: active.buyXGetY.buyQuantity,
            freeQuantity: active.buyXGetY.freeQuantity,
            endDate: active.buyXGetY.endDate,
            discount: promotionDiscount,
            freeUnits: bxgy?.freeUnits ?? 0,
            unitsToNextFree: bxgy?.unitsToNextFree ?? null,
          }
        : null,
      freeShipping: shippingPromo
        ? {
            _id: shippingPromo._id,
            nameEn: shippingPromo.nameEn,
            nameAr: shippingPromo.nameAr,
            minSubtotal: shippingPromo.minSubtotal,
            endDate: shippingPromo.endDate,
            qualifies: freeShippingQualifies,
            remaining: roundMoney(Math.max(0, shippingPromo.minSubtotal - merchandiseTotal)),
          }
        : null,
    },
  };
};
