// src/services/partners/sources.js — «جالك منين»: visits and orders by where the partner shared their link.
import { DIRECT, SHARE_SOURCES, cleanSource } from '../../constants/shareSources.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import Coupon from '../../models/Coupon.js';
import PartnerClick from '../../models/PartnerClick.js';
import PartnerVisit from '../../models/PartnerVisit.js';
import User from '../../models/User.js';
import { cleanVisitor } from './attribution.js';
import { LIVE_SALE } from './ledger.js';
import { oid } from './shared.js';

export const cairoDay = (at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(at);

/** Opening the same link again inside this time is the same visit. */
const SAME_VISIT_MS = 30 * 60 * 1000;

/** Keep the visitor's click. False when it is the same visit going on. */
const recordClick = async (visitor, partner, via, at) => {
  const key = { visitor, partner, day: cairoDay(at), via };
  const write = () => PartnerClick.findOneAndUpdate(key, { $set: { lastAt: at } }, { upsert: true, returnDocument: 'before' }).lean();
  // Two first clicks at the same moment: the row is there now.
  const before = await write().catch((error) => (error?.code === 11000 ? write() : Promise.reject(error)));
  return !before || +at - +before.lastAt > SAME_VISIT_MS;
};

/**
 * One more visit from a partner's link. Codes that are not an active partner's count nothing. `visitor` is missing from
 * pages opened before visitors were counted, and from browsers that keep nothing.
 */
export const recordVisit = async (code, via, visitorId = null, at = new Date()) => {
  const coupon = await Coupon.findOne({ code: String(code || '').toUpperCase().trim(), source: 'referral', isActive: true }).select('owner').lean();
  if (!coupon?.owner || !(await User.exists({ _id: coupon.owner, 'partner.isPartner': true }))) return false;
  const visitor = cleanVisitor(visitorId);
  if (visitor && !(await recordClick(visitor, coupon.owner, cleanSource(via) ?? DIRECT, at))) return true;
  const key = { partner: coupon.owner, day: cairoDay(at), via: cleanSource(via) ?? DIRECT, demo: false };
  try {
    await PartnerVisit.updateOne(key, { $inc: { count: 1 } }, { upsert: true });
  } catch (error) {
    // Two first visits of the day at the same moment: the row is there now.
    if (error?.code !== 11000) throw error;
    await PartnerVisit.updateOne(key, { $inc: { count: 1 } });
  }
  return true;
};

/** Visits and orders (not cancelled) per source inside [start, end), the busiest first. */
export const mergeSources = (visits, orders) => {
  const row = (via) => ({ via, visits: visits.find((v) => v._id === via)?.n ?? 0, orders: orders.filter((o) => (o._id ?? DIRECT) === via).reduce((n, o) => n + o.n, 0) });
  return [...SHARE_SOURCES, DIRECT].map(row).filter((r) => r.visits || r.orders).sort((a, b) => b.orders - a.orders || b.visits - a.visits);
};

export const sourcesOf = async (partnerId, start, end) => {
  const [visits, orders] = await Promise.all([
    PartnerVisit.aggregate([
      { $match: { partner: oid(partnerId), day: { $gte: cairoDay(start), $lt: cairoDay(end) } } },
      { $group: { _id: '$via', n: { $sum: '$count' } } },
    ]),
    CommissionTransaction.aggregate([
      { $match: { ...LIVE_SALE, partner: oid(partnerId), createdAt: { $gte: start, $lt: end } } },
      { $group: { _id: '$via', n: { $sum: 1 } } },
    ]),
  ]);
  return mergeSources(visits, orders);
};

/** Adds `customer` to order rows: the account, or a guest's phone. Orders placed without an account count as people too. */
export const WITH_CUSTOMER = [
  { $lookup: { from: 'orders', localField: 'order', foreignField: '_id', pipeline: [{ $project: { phone: '$shippingAddress.phone' } }], as: 'placed' } },
  { $set: { customer: { $ifNull: ['$buyer', { $first: '$placed.phone' }] } } },
];

/** Who bought with the code inside [start, end), and how many of them for the first time. */
export const customersOf = async (partnerId, start, end) => {
  const [row] = await CommissionTransaction.aggregate([
    { $match: { ...LIVE_SALE, partner: oid(partnerId), createdAt: { $lt: end } } },
    ...WITH_CUSTOMER,
    { $match: { customer: { $ne: null } } },
    { $group: { _id: '$customer', first: { $min: '$createdAt' }, last: { $max: '$createdAt' } } },
    { $match: { last: { $gte: start } } },
    { $group: { _id: null, count: { $sum: 1 }, fresh: { $sum: { $cond: [{ $gte: ['$first', start] }, 1, 0] } } } },
  ]);
  return { count: row?.count ?? 0, fresh: row?.fresh ?? 0 };
};
