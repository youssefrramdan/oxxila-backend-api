// src/services/partners/caps.js
//
// The most an order with a partner's code may give away, in % of its goods before discounts. The owner
// changes the numbers, and an empty one (null) is off:
//   commission — the partner's rate, extras included (this one is % of what the customer paid for the goods)
//   discount   — everything off the goods: the code and the store's own promotions together
//   total      — discount + commission. The customer's price is settled first, the commission takes what is left
//   margin     — not a limit: an order that leaves the store less than this is marked for the team
// Only the part the code adds is ever cut: a store promotion everyone gets stays whole.
import LoyaltySettings from '../../models/LoyaltySettings.js';
import OrderCost from '../../models/OrderCost.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import User from '../../models/User.js';
import { LIVE_SALE } from './ledger.js';
import { saveOrderCosts } from '../productCosts.js';

const round = (value) => Math.round((Number(value) || 0) * 100) / 100;
/** Down to the piaster; the small push keeps 19.99999… (floating point) from losing one. */
const floor = (value) => Math.floor(value * 100 + 1e-6) / 100;

export const CAP_KEYS = ['commission', 'discount', 'total', 'margin'];

export const capsOf = (settings) => Object.fromEntries(CAP_KEYS.map((key) => [key, settings?.partnerCaps?.[key] ?? null]));

/** Most EGP off these goods, or null when nothing limits it (pure). */
export const discountLimit = (caps, subtotal) => {
  const percents = [caps.discount, caps.total].filter((value) => value != null);
  return percents.length ? floor((subtotal * Math.min(...percents)) / 100) : null;
};

/** Highest commission rate this order can pay, or null when nothing limits it (pure). */
export const rateLimit = (caps, { subtotal = 0, discountAmount = 0 }) => {
  const limits = [];
  if (caps.commission != null) limits.push(caps.commission);
  const base = subtotal - discountAmount;
  if (caps.total != null && base > 0) limits.push(floor((Math.max(0, (subtotal * caps.total) / 100 - discountAmount) / base) * 100));
  return limits.length ? Math.min(...limits) : null;
};

export const underCap = (rate, limit) => (limit == null ? rate : Math.min(rate, limit));

/** A rate shown to a partner never promises more than the commission cap. */
export const shownRate = (settings, rate) => underCap(rate, capsOf(settings).commission);

/** The limit for a coupon on this subtotal: only a partner's code has one. */
export const discountLimitFor = async (coupon, subtotal) => {
  if (coupon?.source !== 'referral' || !coupon.owner) return null;
  const limit = discountLimit(capsOf(await LoyaltySettings.getSingleton()), subtotal);
  if (limit == null) return null;
  return (await User.exists({ _id: coupon.owner, 'partner.isPartner': true })) ? limit : null;
};

/** What the store keeps of a sale after the goods and the commission, in % (pure). null = a cost is missing. */
export const marginOf = ({ revenue, lines, commission }) => {
  if (!(revenue > 0) || !lines?.length || lines.some((line) => line.unitCost == null)) return null;
  const cost = lines.reduce((sum, line) => sum + line.unitCost * line.quantity, 0);
  return round(((revenue - cost - commission) / revenue) * 100);
};

/** Note the margin on an order's commission row, and mark it when it is under the owner's number. */
export const markMargin = async (order, row, settings) => {
  const { margin: least } = capsOf(settings);
  if (least == null) return;
  await saveOrderCosts(order);
  const costs = await OrderCost.findOne({ order: order._id }).select('lines').lean();
  const margin = marginOf({ revenue: row.base, lines: costs?.lines, commission: row.amount });
  if (margin != null) await CommissionTransaction.updateOne({ _id: row._id }, { $set: { margin, lowMargin: margin < least } });
};

const LOW_MARGIN_DAYS = 30;
/** Live orders of the last month that left the store less than the owner's number. */
export const lowMarginFilter = (real) => ({ ...real, ...LIVE_SALE, lowMargin: true, createdAt: { $gte: new Date(Date.now() - LOW_MARGIN_DAYS * 24 * 60 * 60 * 1000) } });

/** Levels whose own numbers pass a cap: what they promise is not what an order will pay (pure). */
export const levelsOverCaps = (settings) => {
  const caps = capsOf(settings);
  const levels = settings.partnersHub?.tiersEnabled
    ? settings.partnerTiers ?? []
    : [{ key: 'default', nameAr: 'الأساسي', nameEn: 'Default', commissionRate: settings.partnerCommissionRate ?? 20, customerDiscount: settings.referralDiscountType === 'percentage' ? settings.referralDiscountValue ?? 0 : 0 }];
  return levels
    .map((t) => {
      const discount = t.customerDiscount ?? 0;
      const total = round(discount + (t.commissionRate * (100 - discount)) / 100);
      const over = [
        caps.commission != null && t.commissionRate > caps.commission && 'commission',
        caps.discount != null && discount > caps.discount && 'discount',
        caps.total != null && total > caps.total && 'total',
      ].filter(Boolean);
      return { key: t.key, nameAr: t.nameAr, nameEn: t.nameEn, commission: t.commissionRate, discount, total, over };
    })
    .filter((t) => t.over.length);
};
