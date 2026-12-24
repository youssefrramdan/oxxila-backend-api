// src/utils/promotions.js
//
// Automatic promotions (no code needed), applied in the cart, the guest cart and at order time:
//  - percentOff:     P% off every in-scope unit (units already on a timed product offer are skipped).
//  - buyXGetY:       every (buy + free) in-scope units → the cheapest `free` are free.
//  - bundleDiscount: every (buy + get) in-scope units → the cheapest `get` are P% off.
//  - freeShipping:   shipping is waived once the merchandise total reaches minSubtotal.
import Product from '../models/Product.js';
import Promotion from '../models/Promotion.js';
import { isProductOfferLive } from './productOffer.js';

const roundMoney = (n) => Math.round(n * 100) / 100;
const idOf = (value) => String(value?._id ?? value ?? '');

/** Every live promotion right now, newest first; the legacy one-per-type keys stay for older callers. */
export const getActivePromotions = async (now = new Date()) => {
  const live = await Promotion.find({
    isActive: true,
    startDate: { $lte: now },
    endDate: { $gt: now },
  })
    .sort({ startDate: -1, createdAt: -1 })
    .lean();

  return {
    all: live,
    buyXGetY: live.find((promo) => promo.type === 'buyXGetY') ?? null,
    freeShipping: live.find((promo) => promo.type === 'freeShipping') ?? null,
  };
};

/** True when a line (with `product` + `category` ids) is covered by the promotion's scope. */
export const inScope = (promo, line) => {
  const scope = promo?.scope ?? 'all';
  if (scope === 'products') return (promo.products ?? []).some((id) => idOf(id) === idOf(line.product));
  if (scope === 'categories') return (promo.categories ?? []).some((id) => idOf(id) === idOf(line.category));
  return true;
};

/**
 * Cheapest-first group discount over unit prices: every (buy + get) units → the cheapest `get`
 * of them are `percent`% off. Returns the discount and how many more units unlock the next group.
 */
export const computeBundleDiscount = (unitPrices, { buy, get, percent = 100 }) => {
  if (!buy || !get) return { discount: 0, discountedUnits: 0, unitsToNext: null };
  const prices = [...unitPrices].sort((a, b) => a - b);
  const groupSize = buy + get;
  const totalUnits = prices.length;
  const discountedUnits = Math.floor(totalUnits / groupSize) * get;
  const discount = roundMoney(
    prices.slice(0, discountedUnits).reduce((sum, price) => sum + (price * percent) / 100, 0)
  );
  const remainder = totalUnits % groupSize;
  const unitsToNext = remainder === 0 && totalUnits > 0 ? groupSize : groupSize - remainder;
  return { discount, discountedUnits, unitsToNext };
};

/** Legacy whole-store helper (kept for callers/tests): `lines` = [{ price, quantity }]. */
export const computeBuyXGetYDiscount = (lines, promo) => {
  const units = [];
  for (const line of lines) {
    const quantity = Math.max(0, Math.floor(Number(line.quantity) || 0));
    for (let i = 0; i < quantity; i += 1) units.push(Number(line.price) || 0);
  }
  const r = computeBundleDiscount(units, { buy: promo?.buyQuantity, get: promo?.freeQuantity, percent: 100 });
  return { discount: r.discount, freeUnits: r.discountedUnits, unitsToNextFree: r.unitsToNext };
};

/**
 * Adds `product`, `category` and `onOffer` (timed product offer live) to cart/order lines,
 * loading what the lines don't carry in one query.
 */
export const enrichPromotionLines = async (lines, now = new Date()) => {
  const ids = [...new Set(lines.map((line) => idOf(line.product ?? line._id)).filter(Boolean))];
  const products = ids.length
    ? await Product.find({ _id: { $in: ids } }).select('category priceAfterDiscount offerEndsAt').lean()
    : [];
  const byId = new Map(products.map((p) => [String(p._id), p]));
  return lines.map((line) => {
    const id = idOf(line.product ?? line._id);
    const product = byId.get(id);
    return {
      price: Number(line.price) || 0,
      quantity: Math.max(0, Math.floor(Number(line.quantity) || 0)),
      product: id,
      category: idOf(product?.category),
      onOffer: product ? isProductOfferLive(product, now) : false,
    };
  });
};

const nameOf = (promo) => ({ _id: promo._id, type: promo.type, nameEn: promo.nameEn, nameAr: promo.nameAr, endDate: promo.endDate });

/**
 * Promotion totals for a priced cart.
 * @param active        result of getActivePromotions()
 * @param lines         [{ price, quantity, product?, category?, onOffer? }] (enrichPromotionLines adds the ids)
 * @param subtotal      sum of lines
 * @param otherDiscount coupon discount already applied (counts toward the free-shipping threshold)
 */
export const evaluatePromotions = (active, { lines, subtotal, otherDiscount = 0 }) => {
  const promos = active?.all ?? [active?.buyXGetY, active?.freeShipping].filter(Boolean);

  // One entry per unit, so percentages and cheapest-first groups work unit by unit.
  const units = [];
  for (const line of lines ?? []) {
    const quantity = Math.max(0, Math.floor(Number(line.quantity) || 0));
    for (let i = 0; i < quantity; i += 1) units.push({ line, price: Number(line.price) || 0 });
  }

  const applied = [];

  // 1) percentOff — each unit takes the best single percentage that covers it. A promotion below
  //    its minimum order amount isn't applied (reported with what's still missing).
  const base = subtotal - otherDiscount;
  const percentPromos = promos.filter((p) => p.type === 'percentOff' && p.discountPercent);
  const qualifying = percentPromos.filter((p) => p.minSubtotal == null || base >= p.minSubtotal);
  const percentTotals = new Map();
  for (const unit of units) {
    if (unit.line.onOffer) continue;
    let best = null;
    for (const promo of qualifying) {
      if (!inScope(promo, unit.line)) continue;
      if (!best || promo.discountPercent > best.discountPercent) best = promo;
    }
    if (!best) continue;
    const off = (unit.price * best.discountPercent) / 100;
    unit.price -= off;
    percentTotals.set(String(best._id), (percentTotals.get(String(best._id)) ?? 0) + off);
  }
  for (const promo of percentPromos) {
    const ok = qualifying.includes(promo);
    applied.push({
      ...nameOf(promo),
      discountPercent: promo.discountPercent,
      scope: promo.scope ?? 'all',
      discount: roundMoney(percentTotals.get(String(promo._id)) ?? 0),
      remaining: ok ? 0 : roundMoney(promo.minSubtotal - base),
    });
  }

  // 2) buyXGetY / bundleDiscount over the (possibly already discounted) in-scope units.
  let legacyBxgy = null;
  for (const promo of promos.filter((p) => p.type === 'buyXGetY' || p.type === 'bundleDiscount')) {
    const percent = promo.type === 'buyXGetY' ? 100 : promo.discountPercent ?? 0;
    const scoped = units.filter((unit) => inScope(promo, unit.line));
    const r = computeBundleDiscount(scoped.map((u) => u.price), {
      buy: promo.buyQuantity,
      get: promo.freeQuantity,
      percent,
    });
    // Take the discounted units out of later bundles (cheapest first, as computed).
    const sorted = [...scoped].sort((a, b) => a.price - b.price);
    for (const unit of sorted.slice(0, r.discountedUnits)) unit.price -= (unit.price * percent) / 100;
    const entry = {
      ...nameOf(promo),
      buyQuantity: promo.buyQuantity,
      freeQuantity: promo.freeQuantity,
      discountPercent: percent,
      scope: promo.scope ?? 'all',
      discount: r.discount,
      discountedUnits: r.discountedUnits,
      unitsToNext: r.unitsToNext,
    };
    applied.push(entry);
    if (promo.type === 'buyXGetY' && !legacyBxgy) legacyBxgy = entry;
  }

  // Coupon + promotions can never exceed the merchandise subtotal.
  const raw = applied.reduce((sum, a) => sum + a.discount, 0);
  const promotionDiscount = roundMoney(Math.min(raw, Math.max(0, subtotal - otherDiscount)));
  const merchandiseTotal = roundMoney(Math.max(0, subtotal - otherDiscount - promotionDiscount));

  const shippingPromo = active?.freeShipping ?? promos.find((p) => p.type === 'freeShipping') ?? null;
  const freeShippingQualifies = Boolean(shippingPromo) && merchandiseTotal >= shippingPromo.minSubtotal;

  return {
    promotionDiscount,
    freeShipping: freeShippingQualifies,
    summary: {
      applied,
      buyXGetY: legacyBxgy
        ? {
            _id: legacyBxgy._id,
            nameEn: legacyBxgy.nameEn,
            nameAr: legacyBxgy.nameAr,
            buyQuantity: legacyBxgy.buyQuantity,
            freeQuantity: legacyBxgy.freeQuantity,
            endDate: legacyBxgy.endDate,
            discount: legacyBxgy.discount,
            freeUnits: legacyBxgy.discountedUnits,
            unitsToNextFree: legacyBxgy.unitsToNext,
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

/** Load live promotions once, and evaluate them for any coupon discount (utils/orderDiscounts.js calls it). */
export const promotionEvaluator = async ({ lines, subtotal }) => {
  const [active, enriched] = await Promise.all([getActivePromotions(), enrichPromotionLines(lines)]);
  return (otherDiscount = 0) => evaluatePromotions(active, { lines: enriched, subtotal, otherDiscount });
};
