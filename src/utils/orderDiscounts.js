// src/utils/orderDiscounts.js
//
// What comes off the goods of an order: the coupon, then the store's own promotions. The bag, the guest's bag, checkout
// and orders the team writes all price through `priceDiscounts`, so the price shown is the price paid.
import { discountLimitFor } from '../services/partners/caps.js';
import { promotionEvaluator } from './promotions.js';

const round = (value) => Math.round((Number(value) || 0) * 100) / 100;

const lineProductId = (line) => String(line?.product?._id ?? line?.product ?? '');

/** Cart/order line for a `freeProduct` coupon's product (lines: [{ product, price, quantity }]). */
export const findFreeProductLine = (coupon, lines) =>
  (lines ?? []).find((line) => lineProductId(line) === String(coupon.freeProduct));

/** Compute coupon discount amount capped at the cart subtotal (0 for freeShipping) */
export const calculateCouponDiscount = (coupon, subtotal, lines = null) => {
  if (!coupon || coupon.discountType === 'freeShipping') return 0;
  if (coupon.discountType === 'freeProduct') {
    // One unit of the reward product becomes free.
    const line = findFreeProductLine(coupon, lines);
    return line ? round(Math.min(Number(line.price) || 0, subtotal)) : 0;
  }
  const raw = coupon.discountType === 'percentage' ? (subtotal * coupon.discountValue) / 100 : coupon.discountValue;
  return round(Math.min(raw, subtotal));
};

const NO_PROMOTIONS = { promotionDiscount: 0, freeShipping: false, summary: { applied: [], buyXGetY: null, freeShipping: null } };

/**
 * Cut the coupon until it fits under `limit` next to the promotions (pure). A smaller coupon can bring a promotion with
 * a minimum order back, so it is tried again until nothing moves.
 */
export const fitDiscounts = ({ full, limit, evaluate }) => {
  let couponDiscount = full;
  let promotions = evaluate(couponDiscount);
  if (limit == null) return { couponDiscount, promotions, capped: false };
  while (couponDiscount > 0) {
    const fits = round(Math.max(0, Math.min(couponDiscount, limit - promotions.promotionDiscount)));
    if (fits === couponDiscount) break;
    couponDiscount = fits;
    promotions = evaluate(couponDiscount);
  }
  return { couponDiscount, promotions, capped: couponDiscount < full };
};

/** `withPromotions: false` for orders the team writes by hand: only the coupon counts there. */
export const priceDiscounts = async ({ coupon = null, lines, subtotal, withPromotions = true }) => {
  const full = calculateCouponDiscount(coupon, subtotal, lines);
  const [limit, evaluate] = await Promise.all([
    full > 0 ? discountLimitFor(coupon, subtotal) : null,
    withPromotions ? promotionEvaluator({ lines: lines.map(({ product, price, quantity }) => ({ product, price, quantity })), subtotal }) : () => NO_PROMOTIONS,
  ]);
  const { couponDiscount, promotions, capped } = fitDiscounts({ full, limit, evaluate });
  return {
    couponDiscount,
    // A cut code no longer takes its own %: what is shown is what it really takes.
    discountValue: capped && coupon.discountType === 'percentage' ? Math.round((couponDiscount / subtotal) * 1000) / 10 : coupon?.discountValue ?? null,
    promotionDiscount: promotions.promotionDiscount,
    freeShipping: coupon?.discountType === 'freeShipping' || promotions.freeShipping,
    promotion: promotions.summary,
  };
};
