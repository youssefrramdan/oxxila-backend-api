// src/services/partners/risk.js
//
// Watches for sales that are not really sales: the partner buying through someone else's name, one customer ordering
// again and again, partners who share a wallet, and too many orders that never end as a sale. Each finding is a case
// (PartnerCase) with a score and its reasons. A high one on an order holds that order's commission, nothing else: the
// order goes on, and the customer never notices. The team then releases the commission or cancels it.
import logger from '../../config/logger.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import LoyaltySettings from '../../models/LoyaltySettings.js';
import Order from '../../models/Order.js';
import PartnerCase from '../../models/PartnerCase.js';
import User from '../../models/User.js';
import { normalizePhone, uniquePhones } from '../../utils/phoneNumber.js';
import { isOwnOrder, soldBy } from './attribution.js';
import { isDemoPartner, realPartners } from './demo.js';
import { isDead, settleOrder } from './ledger.js';
import { DAY, HOUR, oid, same } from './shared.js';
import { cairoDay } from './sources.js';

export const RISK_NUMBERS = ['sameCustomerOrders', 'partnerOrders', 'burstHours', 'minOrders', 'cancelRate', 'refuseRate', 'returnRate'];
const DEFAULTS = { sameCustomerOrders: 3, partnerOrders: 20, burstHours: 24, minOrders: 10, cancelRate: 30, refuseRate: 25, returnRate: 25 };

/** The owner's numbers; null = that rule is off. `hold`: high cases hold the commission. */
export const riskRules = (settings) => ({
  hold: settings?.partnerRisk?.hold ?? true,
  ...Object.fromEntries(RISK_NUMBERS.map((key) => [key, settings?.partnerRisk?.[key] === undefined ? DEFAULTS[key] : settings.partnerRisk[key]])),
});

/** What each finding weighs. 60 and over is high, so one strong sign or two weaker ones together. */
const WEIGHT = { phone: 70, wallet: 70, phoneUsed: 40, address: 40, repeat: 40, burst: 40, rate: 40, rateFar: 70 };
const HIGH = 60;
export const scoreOf = (signals) => Math.min(100, signals.reduce((sum, signal) => sum + signal.score, 0));
export const levelOf = (score) => (score >= HIGH ? 'high' : 'medium');

// ── Who is who (pure) ──

const DIGITS = { '٠': 0, '١': 1, '٢': 2, '٣': 3, '٤': 4, '٥': 5, '٦': 6, '٧': 7, '٨': 8, '٩': 9 };

/** One form of an address line, however it was typed. Null when it is too vague to say two people share it (no number). */
export const addressKey = (address) => {
  const line = String(address?.addressLine ?? '')
    .toLowerCase()
    .replace(/[٠-٩]/g, (d) => DIGITS[d])
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter((word) => word && !['شارع', 'ش', 'street', 'st', 'رقم', 'عماره', 'عمارة', 'building'].includes(word))
    .join(' ');
  if (line.length < 8 || !/\d/.test(line)) return null;
  const governorate = address.governorateId ?? address.governorate?.id;
  const district = address.districtId ?? address.district?.id ?? 'other';
  return `${governorate}|${district}|${line}`;
};

/** A payout account in one form; a wallet and an InstaPay on the same number are the same account. */
export const accountKey = (method) => {
  const raw = String(method?.account ?? '').trim();
  if (method?.type === 'bank') return raw.replace(/[^a-z0-9]/gi, '').toUpperCase() || null;
  return normalizePhone(raw) || raw.toLowerCase() || null;
};

const accountsOf = (user) => (user?.partner?.payoutMethods ?? []).map(accountKey).filter(Boolean);
/** The partner's own numbers. `phones` also has every number they ever sent an order to, so it says less. */
const ownPhones = (user) => uniquePhones([user?.phone, user?.partner?.prAddress?.phone]);
const addressesOf = (user) => [user?.partner?.prAddress, ...(user?.addresses ?? [])].filter(Boolean).map(addressKey).filter(Boolean);
const meet = (a, b) => a.some((x) => b.includes(x));

const sameCustomer = (a, b) =>
  Boolean((a.user && b.user && same(a.user, b.user)) || (a.shippingAddress?.phone && a.shippingAddress.phone === b.shippingAddress?.phone) || (addressKey(a.shippingAddress) && addressKey(a.shippingAddress) === addressKey(b.shippingAddress)));

/** What is odd about one order. `nearby`: the partner's standing orders around the same time, this one included. */
export const orderSignals = ({ partner, buyer = null, order, nearby = [], rules }) => {
  const signals = [];
  const add = (rule, more = {}) => signals.push({ rule, score: WEIGHT[rule], ...more });
  const phones = uniquePhones([order.shippingAddress?.phone, buyer?.phone]);
  const accounts = accountsOf(partner);
  if (meet(phones, ownPhones(partner))) add('phone');
  else if (meet(phones, uniquePhones(partner.phones)) || meet(uniquePhones(buyer?.phones), ownPhones(partner))) add('phoneUsed');
  if (meet([...phones, ...accountsOf(buyer)], accounts)) add('wallet');
  const address = addressKey(order.shippingAddress);
  if (address && addressesOf(partner).includes(address)) add('address');
  const again = nearby.filter((o) => sameCustomer(o, order)).length;
  if (rules.sameCustomerOrders != null && rules.burstHours != null && again >= rules.sameCustomerOrders) add('repeat', { count: again, hours: rules.burstHours });
  return signals;
};

/** Shares of a partner's finished orders that did not end as a sale (pure). */
export const rateSignals = (orders, rules) => {
  const finished = orders.filter((o) => ['delivered', 'partially_returned', 'returned', 'cancelled'].includes(o.orderStatus));
  const total = finished.length;
  if (rules.minOrders == null || total < Math.max(1, rules.minOrders)) return [];
  // Sent out and never handed over: the customer refused it or did not answer.
  const refused = (o) => !o.deliveredAt && (o.orderStatus === 'returned' || (o.orderStatus === 'cancelled' && (o.fulfillment?.attempts ?? 0) > 0));
  const counts = {
    refuseRate: finished.filter(refused).length,
    cancelRate: finished.filter((o) => o.orderStatus === 'cancelled' && !refused(o)).length,
    returnRate: finished.filter((o) => o.deliveredAt && ['returned', 'partially_returned'].includes(o.orderStatus)).length,
  };
  return Object.entries(counts).flatMap(([rule, count]) => {
    const limit = rules[rule];
    const value = Math.round((count / total) * 100);
    if (limit == null || value <= limit) return [];
    return [{ rule, score: value >= limit * 1.5 ? WEIGHT.rateFar : WEIGHT.rate, value, limit, count, total }];
  });
};

/** Partners who share a wallet, phone or address: [{ a, b, rule }], `a` before `b` (pure). */
export const sharedBetween = (partners) => {
  const found = new Map();
  const collect = (rule, keysOf) => {
    const owners = new Map();
    for (const partner of partners) for (const key of new Set(keysOf(partner))) owners.set(key, [...(owners.get(key) ?? []), String(partner._id)]);
    for (const ids of owners.values()) {
      const sorted = ids.sort();
      sorted.forEach((a, i) => sorted.slice(i + 1).forEach((b) => found.set(`pair:${a}:${b}:${rule}`, { a, b, rule })));
    }
  };
  collect('wallet', accountsOf);
  collect('phone', ownPhones);
  collect('address', addressesOf);
  return found;
};

// ── Cases ──

/** Open a case, or bring one that is still open up to date. Null when it was already decided. */
const openCase = async ({ key, signals, ...fields }) => {
  const score = scoreOf(signals);
  const set = { ...fields, signals, score, level: levelOf(score), status: 'open' };
  const write = () => PartnerCase.findOneAndUpdate({ key, status: { $in: ['open', 'moot'] } }, { $set: set }, { returnDocument: 'after' }).lean();
  const there = await write();
  if (there) return there;
  try {
    return (await PartnerCase.create({ key, ...set })).toObject();
  } catch (error) {
    if (error?.code !== 11000) throw error;
    return write();
  }
};

const PARTNER_FIELDS = 'phone phones addresses partner.payoutMethods partner.prAddress';
const NEARBY = 500;

/** Look at one order that has a commission. Safe to run again: what the team decided stays. */
export const assessOrder = async (orderId, { others = true } = {}) => {
  const row = await CommissionTransaction.findOne({ order: orderId, kind: 'order' }).select('partner status review demo').lean();
  const order = row && !row.demo ? await Order.findById(orderId).select('user shippingAddress createdAt orderStatus paymentStatus').lean() : null;
  if (!order || isDead(order)) return null;
  const [partner, buyer, settings] = await Promise.all([User.findById(row.partner).select(PARTNER_FIELDS).lean(), order.user ? User.findById(order.user).select(PARTNER_FIELDS).lean() : null, LoyaltySettings.getSingleton()]);
  const rules = riskRules(settings);
  let found = null;
  // The owner chose to pay partners on their own orders: then buying for yourself is not a finding.
  if (partner && !isOwnOrder(partner, { userId: order.user, phone: order.shippingAddress?.phone }) && !(await isDemoPartner(partner._id))) {
    const span = (rules.burstHours ?? 0) * HOUR;
    const at = +order.createdAt;
    const nearby = span
      ? (await Order.find({ pr: null, ...soldBy([partner._id]), createdAt: { $gte: new Date(at - span), $lte: new Date(at + span) } }).select('user shippingAddress createdAt orderStatus paymentStatus').sort({ createdAt: -1 }).limit(NEARBY).lean()).filter((o) => !isDead(o))
      : [];
    const signals = orderSignals({ partner, buyer, order, nearby, rules });
    if (signals.length) {
      const held = rules.hold && levelOf(scoreOf(signals)) === 'high' && ['pending', 'holding'].includes(row.status);
      found = await openCase({ key: `order:${order._id}`, kind: 'order', partner: partner._id, order: order._id, signals, held });
      if (found && held) await CommissionTransaction.updateOne({ _id: row._id, review: null, status: { $in: ['pending', 'holding'] } }, { $set: { review: 'open' } });
      // The orders before this one were fine alone; together they are not.
      if (others && signals.some((s) => s.rule === 'repeat')) for (const o of nearby) if (!same(o._id, order._id) && sameCustomer(o, order)) await assessOrder(o._id, { others: false });
    }
    const before = nearby.filter((o) => +o.createdAt <= at).length;
    if (rules.partnerOrders != null && span && before >= rules.partnerOrders) await openCase({ key: `burst:${partner._id}:${cairoDay(order.createdAt)}`, kind: 'partner', partner: partner._id, signals: [{ rule: 'burst', score: WEIGHT.burst, count: before, hours: rules.burstHours }] });
  }
  await CommissionTransaction.updateOne({ _id: row._id }, { $set: { checkedAt: new Date() } });
  return found;
};

const RATE_DAYS = 90;

/** Too many cancelled, refused or returned orders in the last 90 days. One case a month at most. */
export const assessRates = async (partnerId, now = new Date()) => {
  if (await isDemoPartner(partnerId)) return null;
  const [orders, settings] = await Promise.all([
    Order.find({ pr: null, ...soldBy([partnerId]), createdAt: { $gte: new Date(+now - RATE_DAYS * DAY) } }).select('orderStatus deliveredAt fulfillment.attempts').lean(),
    LoyaltySettings.getSingleton(),
  ]);
  const signals = rateSignals(orders, riskRules(settings));
  return signals.length ? openCase({ key: `rates:${partnerId}:${cairoDay(now).slice(0, 7)}`, kind: 'partner', partner: oid(partnerId), signals }) : null;
};

/** Partners who share a wallet, phone or address. Each pair and reason is reported once. */
export const assessPairs = async () => {
  const { partner: real } = await realPartners();
  const partners = await User.find({ 'partner.isPartner': true, _id: real }).select(PARTNER_FIELDS).lean();
  const pairs = sharedBetween(partners);
  const known = new Set(await PartnerCase.distinct('key', { key: { $in: [...pairs.keys()] } }));
  for (const [key, { a, b, rule }] of pairs) if (!known.has(key)) await openCase({ key, kind: 'partner', partner: oid(a), other: oid(b), signals: [{ rule, score: WEIGHT[rule] }] });
};

/** After a change to an order: a dead one needs no decision, and the partner's shares are counted again. Never throws. */
export const onOrderSettled = async (row, order) => {
  try {
    if (isDead(order) && row.review !== 'refused') {
      const { modifiedCount } = await PartnerCase.updateOne({ order: order._id, status: 'open' }, { $set: { status: 'moot', held: false } });
      // Brought back later, it is looked at again (runRiskMaintenance).
      if (modifiedCount) await CommissionTransaction.updateOne({ _id: row._id }, { $set: { review: null, checkedAt: null } });
    }
    await assessRates(row.partner);
  } catch (error) {
    logger.error(`Risk check failed for partner ${row.partner}: ${error.message}`);
  }
};

const BATCH = 200;

/** Hourly: orders whose check was missed, decisions that did not reach the ledger, and partners who share an account. */
export const runRiskMaintenance = async () => {
  const [waiting, decided] = await Promise.all([
    CommissionTransaction.find({ kind: 'order', status: { $in: ['pending', 'holding'] }, checkedAt: null, demo: null }).sort({ createdAt: 1 }).limit(BATCH).select('order').lean(),
    PartnerCase.find({ kind: 'order', status: { $in: ['released', 'refused'] }, decidedAt: { $gte: new Date(Date.now() - 2 * DAY) } }).select('order status').lean(),
  ]);
  for (const { order, status } of decided) {
    const { modifiedCount } = await CommissionTransaction.updateOne({ order, kind: 'order', review: { $ne: status } }, { $set: { review: status } });
    if (modifiedCount) await settleOrder(order);
  }
  for (const { order } of waiting) await assessOrder(order).catch((error) => logger.error(`Risk check failed for order ${order}: ${error.message}`));
  await assessPairs();
};

/** Open cases of real partners, and how many of them hold a commission. */
export const countCases = async (filter = {}) => {
  const [row] = await PartnerCase.aggregate([{ $match: { status: 'open', ...filter } }, { $group: { _id: null, count: { $sum: 1 }, held: { $sum: { $cond: ['$held', 1, 0] } } } }]);
  return { count: row?.count ?? 0, held: row?.held ?? 0 };
};
/** Cases of one partner, on either side of a pair. */
export const casesOf = (partnerId) => ({ $or: [{ partner: oid(partnerId) }, { other: oid(partnerId) }] });
