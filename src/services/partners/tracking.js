// src/services/partners/tracking.js — what a partner's link and code brought: visits, visitors, bags, orders, and why
// each order is (or is not) theirs. No visitor or customer is named here.
import CommissionTransaction from '../../models/CommissionTransaction.js';
import Order from '../../models/Order.js';
import PartnerClick from '../../models/PartnerClick.js';
import { DIRECT } from '../../constants/shareSources.js';
import { attributionRules, ownerOfSale, soldBy } from './attribution.js';
import { LIVE_ORDER, cairoMidnight, cairoParts, commissionBase, getPartnerSettings } from './program.js';
import { cairoDay, sourcesOf } from './sources.js';
import { DAY, oid, orderRef } from './shared.js';

const LIST = 50;
const has = (field) => ({ $max: { $cond: [{ $ne: [{ $ifNull: [`$${field}`, null] }, null] }, 1, 0] } });

/** Visitors, how many of them filled a bag and how many bought: overall and per source. A visitor counts once in each. */
const visitorsOf = async (partnerId, start, end) => {
  const match = { $match: { partner: oid(partnerId), day: { $gte: cairoDay(start), $lt: cairoDay(end) } } };
  const count = (person, group) => PartnerClick.aggregate([match, { $group: { _id: person, cart: has('cartAt'), bought: has('orderedAt') } }, { $group: { _id: group, visitors: { $sum: 1 }, carts: { $sum: '$cart' }, buyers: { $sum: '$bought' } } }]);
  const [[all], bySource] = await Promise.all([count({ visitor: '$visitor' }, null), count({ visitor: '$visitor', via: '$via' }, '$_id.via')]);
  return { all: { visitors: all?.visitors ?? 0, carts: all?.carts ?? 0, buyers: all?.buyers ?? 0 }, bySource: new Map(bySource.map((r) => [r._id, r])) };
};

/** Share of the visitors who bought, in %; null before anyone came. */
export const conversionOf = ({ visitors, buyers }) => (visitors > 0 ? Math.round((buyers / visitors) * 1000) / 10 : null);

/** Totals and the row of each source inside [start, end). */
export const funnelOf = async (partnerId, start, end) => {
  const [sources, people] = await Promise.all([sourcesOf(partnerId, start, end), visitorsOf(partnerId, start, end)]);
  const rows = sources.map((row) => {
    const { visitors = 0, carts = 0, buyers = 0 } = people.bySource.get(row.via) ?? {};
    return { ...row, visitors, carts, buyers, conversion: conversionOf({ visitors, buyers }) };
  });
  const sum = (key) => sources.reduce((n, row) => n + row[key], 0);
  return { sources: rows, totals: { visits: sum('visits'), orders: sum('orders'), ...people.all, conversion: conversionOf(people.all) } };
};

/** How an order stands for this partner. Orders from before attribution was kept came by code. */
const saleRow = (order, partnerId) => {
  const a = order.attribution;
  const mine = ownerOfSale(order) === String(partnerId);
  const other = a && [a.codePartner, a.linkPartner].find((p) => p && String(p._id ?? p) !== String(partnerId));
  return {
    _id: order._id,
    orderRef: orderRef(order._id),
    createdAt: order.createdAt,
    sales: commissionBase(order),
    cancelled: LIVE_ORDER.orderStatus.$nin.includes(order.orderStatus) || order.paymentStatus === 'refunded',
    mine,
    self: Boolean(a?.self) && mine,
    reason: a?.reason ?? 'code',
    via: mine ? (order.couponVia ?? DIRECT) : null,
    clickAt: a?.linkPartner && String(a.linkPartner) === String(partnerId) ? a.clickAt : null,
    other: other ? String(other) : null,
  };
};

const salesList = async (partnerId, start, end) => {
  const id = oid(partnerId);
  const { $or } = soldBy([partnerId]);
  const orders = await Order.find({ pr: null, createdAt: { $gte: start, $lt: end }, $or: [...$or, { 'attribution.linkPartner': id }, { 'attribution.codePartner': id }] })
    .select('+attribution couponOwner couponVia orderStatus paymentStatus subtotal discountAmount returnedAmount createdAt')
    .sort({ createdAt: -1 })
    .limit(LIST)
    .lean();
  return orders.map((o) => saleRow(o, partnerId));
};

/** Sample orders are only rows of the ledger. */
const sampleList = async (partnerId, start, end) =>
  (await CommissionTransaction.find({ partner: oid(partnerId), kind: 'order', 'demo.order': { $exists: true }, createdAt: { $gte: start, $lt: end } }).sort({ createdAt: -1 }).limit(LIST).lean()).map((r) => ({
    _id: r._id, orderRef: orderRef(r.demo.order), createdAt: r.createdAt, sales: r.base, cancelled: r.status === 'reversed', mine: true, self: false, reason: 'code', via: r.via ?? DIRECT, clickAt: null, other: null,
  }));

const midnight = (at) => {
  const { y, m, d } = cairoParts(at);
  return cairoMidnight(y, m, d);
};

/** The tracking tab of a partner's page: the last `days` Cairo days, today included. */
export const trackingOf = async (partnerId, days, now = new Date()) => {
  const start = midnight(new Date(+now - (days - 1) * DAY));
  const end = midnight(new Date(+now + DAY));
  const [funnel, sales, samples, settings] = await Promise.all([funnelOf(partnerId, start, end), salesList(partnerId, start, end), sampleList(partnerId, start, end), getPartnerSettings()]);
  return { days, rules: attributionRules(settings), ...funnel, list: [...sales, ...samples].sort((a, b) => +b.createdAt - +a.createdAt).slice(0, LIST) };
};
