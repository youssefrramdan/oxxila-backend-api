// src/services/partners/ledger.js
//
// The partner money ledger. The rules:
//
//  - Money that can be withdrawn is never edited. When an order comes back, a prize is lost or a reward is taken back
//    after that, a `reversal` row is added that points at the first one (`reverses`).
//  - Before that (pending, holding) the row itself is corrected.
//  - An order's commission waits for the returns window, and longer while a return of that order is open.
//  - An order under review (`review: open`, risk.js) waits for the team; one they refused pays nothing.
//  - Every row has a unique `key`, so the same event twice writes one row. Production's MongoDB is a single server with
//    no transactions: each step is one write that can be run again and lands on the same balance.
import CommissionTransaction from '../../models/CommissionTransaction.js';
import Order from '../../models/Order.js';
import ReturnRequest from '../../models/ReturnRequest.js';
import { getReturnWindowEnd } from '../../utils/returnWindow.js';
import { returnedValue } from '../../utils/returnValue.js';
import { oid } from './shared.js';

const round = (value) => Math.round((Number(value) || 0) * 100) / 100;

/** A return the store has not decided or finished yet. */
export const OPEN_RETURN = ['pending', 'approved', 'picked_up', 'received'];
const DELIVERED = ['delivered', 'partially_returned'];

/** Orders that still stand as a sale: not cancelled, not fully returned. */
export const LIVE_SALE = Object.freeze({ kind: 'order', status: { $ne: 'reversed' }, voidedAt: null });

/** Order rows delivered inside [start, end), without those waiting for a review. Rows from before `deliveredAt` existed became available on delivery. */
export const deliveredBetween = (start, end) => {
  const range = { $gte: start, $lt: end };
  return { ...LIVE_SALE, review: { $ne: 'open' }, status: { $in: ['holding', 'available'] }, $or: [{ deliveredAt: range }, { deliveredAt: null, availableAt: range }] };
};

/** What a sale is worth after the goods that came back, inside an aggregation. */
export const NET_BASE = { $subtract: [{ $ifNull: ['$base', 0] }, { $ifNull: ['$returnedBase', 0] }] };

/** How a row stands: a paid row taken back in full reads as reversed. */
export const standing = (row) => (row.voidedAt ? 'reversed' : row.status);

export const isDead = (order) => ['cancelled', 'returned'].includes(order.orderStatus) || order.paymentStatus === 'refunded';

// ── One order's row (pure) ──

/** Commission of a row once `returned` ([{ product, price, quantity }]) came back. */
export const commissionAfterReturns = (row, order, returned = []) => {
  const gross = row.base ?? round(Math.max(0, (order.subtotal || 0) - (order.discountAmount || 0)));
  const returnedBase = Math.min(gross, returnedValue(order, returned));
  if (!row.lines?.length) return { returnedBase, amount: round(((gross - returnedBase) * row.rate) / 100) };
  // A boost pays each line its own rate, so each product's return is taken from its own lines.
  const totals = new Map();
  for (const line of row.lines) totals.set(String(line.product), (totals.get(String(line.product)) ?? 0) + line.base);
  const amount = row.lines.reduce((sum, line) => {
    const id = String(line.product);
    const back = returnedValue(order, returned.filter((item) => String(item.product) === id));
    const total = totals.get(id);
    return sum + (line.base * (total > 0 ? Math.max(0, 1 - back / total) : 0) * line.rate) / 100;
  }, 0);
  return { returnedBase, amount: round(amount) };
};

/**
 * Where an order's commission row should stand now. `net` is what the order pays in the end; a row that is already
 * available keeps its own amount and gets a reversal row for the difference.
 */
export const planOrderRow = ({ row, order, returned = [], openReturn = false, now = new Date() }) => {
  const dead = isDead(order) || row.review === 'refused';
  const { amount, returnedBase } = commissionAfterReturns(row, order, returned);
  if (row.status === 'available') return { status: 'available', net: dead ? 0 : amount, returnedBase, dead };
  if (dead) return { status: 'reversed', net: 0, dead };
  if (!DELIVERED.includes(order.orderStatus)) return { status: 'pending', net: amount, returnedBase, releaseAt: null, deliveredAt: null, dead };
  const deliveredAt = order.deliveredAt ?? row.deliveredAt ?? now;
  const releaseAt = getReturnWindowEnd(deliveredAt);
  const free = +releaseAt <= +now && !openReturn && row.review !== 'open';
  return { status: free ? 'available' : 'holding', net: amount, returnedBase, releaseAt, deliveredAt, dead };
};

// ── Writing ──

const isDuplicate = (error) => error?.code === 11000;

/** Add a row once. Returns null when a row with that key (or that order, prize or entry) is already there. */
export const addRow = async (fields, options) => {
  try {
    const [row] = await CommissionTransaction.create([fields], options);
    return row;
  } catch (error) {
    if (isDuplicate(error)) return null;
    throw error;
  }
};

const correctionsOf = (rowId) => CommissionTransaction.find({ reverses: rowId }).select('amount').lean();
const netOf = (row, fixes) => round((row.status === 'reversed' ? 0 : row.amount) + fixes.reduce((sum, fix) => sum + fix.amount, 0));

/**
 * One reversal row that brings `row` to `target`. The key counts the corrections read before the target was worked out:
 * if another request added one since, nothing is written and the caller starts again from fresh facts.
 */
const correct = async (row, fixes, target, note) => {
  const diff = round(target - netOf(row, fixes));
  if (!diff) return true;
  const added = await addRow({
    key: `fix:${row._id}:${fixes.length + 1}`,
    partner: row.partner,
    kind: 'reversal',
    reverses: row._id,
    order: row.order ?? null,
    campaign: row.campaign ?? null,
    amount: diff,
    status: 'available',
    availableAt: new Date(),
    note,
  });
  return Boolean(added);
};

const TRIES = 6;

/** Bring a prize or campaign row to `target` (0 takes it back, its value pays it again). */
export const settleTo = async (rowId, target, note = '') => {
  for (let i = 0; i < TRIES; i += 1) {
    const row = await CommissionTransaction.findById(rowId).lean();
    if (!row) return null;
    const fixes = await correctionsOf(rowId);
    if (!(await correct(row, fixes, target, note))) continue;
    return CommissionTransaction.findByIdAndUpdate(rowId, { $set: { voidedAt: target ? null : row.voidedAt ?? new Date() } }, { returnDocument: 'after' }).lean();
  }
  throw new Error(`Ledger row ${rowId} kept changing`);
};

const giveBackBoost = async (row, sign) => {
  if (!row.lines?.length) return;
  const { addBoostUsage, boostUsageOfRow } = await import('./campaigns/index.js');
  await addBoostUsage(boostUsageOfRow(row), sign);
};

const REFUSED = 'Cancelled after a review';
const NOTES = { returned: 'Order returned', cancelled: 'Order cancelled' };
const sameDay = (a, b) => (a ? +new Date(a) : null) === (b ? +new Date(b) : null);

/** Sample rows have no order in the store: their time is all that moves them. */
const settleSample = (row, now) =>
  row.status === 'holding' && (!row.releaseAt || +row.releaseAt <= +now)
    ? CommissionTransaction.updateOne({ _id: row._id, status: 'holding' }, { $set: { status: 'available', availableAt: now } })
    : null;

/** Settle one order's commission from the order and its returns as they are now. Safe to run any number of times. */
export const settleOrder = async (orderId, now = new Date()) => {
  for (let i = 0; i < TRIES; i += 1) {
    // The ledger is read before the order: a correction written meanwhile then shows up as a clash, never as old facts.
    const row = await CommissionTransaction.findOne({ order: orderId, kind: 'order' }).lean();
    if (!row) return null;
    const fixes = row.status === 'available' ? await correctionsOf(row._id) : [];
    const [order, returns] = await Promise.all([
      Order.findById(orderId).select('orderStatus paymentStatus deliveredAt subtotal discountAmount createdAt').lean(),
      ReturnRequest.find({ order: orderId, refundStatus: { $ne: 'rejected' } }).select('refundStatus items').lean(),
    ]);
    if (!order) {
      if (row.demo) await settleSample(row, now);
      return { row, order: null, shrunk: false };
    }
    const plan = planOrderRow({
      row,
      order,
      returned: returns.filter((r) => r.refundStatus === 'refunded').flatMap((r) => r.items),
      openReturn: returns.some((r) => OPEN_RETURN.includes(r.refundStatus)),
      now,
    });
    const shrunk = plan.dead || plan.returnedBase > 0;
    const note = plan.dead ? (isDead(order) ? NOTES[order.orderStatus] ?? 'Order refunded' : REFUSED) : 'Part of the order was returned';

    if (row.status === 'available') {
      if (!(await correct(row, fixes, plan.net, note))) continue;
      const was = await CommissionTransaction.findOneAndUpdate(
        { _id: row._id, voidedAt: plan.dead ? null : { $ne: null } },
        { $set: { voidedAt: plan.dead ? now : null } }
      ).lean();
      if (was) await giveBackBoost(row, plan.dead ? -1 : 1);
      if ((row.returnedBase ?? 0) !== plan.returnedBase) await CommissionTransaction.updateOne({ _id: row._id }, { $set: { returnedBase: plan.returnedBase } });
      return { row, order, shrunk };
    }

    if (plan.status === 'reversed') {
      if (row.status === 'reversed') return { row, order, shrunk };
    } else if (
      row.status === plan.status &&
      row.amount === plan.net &&
      (row.returnedBase ?? 0) === plan.returnedBase &&
      sameDay(row.releaseAt, plan.releaseAt) &&
      sameDay(row.deliveredAt, plan.deliveredAt)
    ) {
      return { row, order, shrunk };
    }
    const set =
      plan.status === 'reversed'
        ? { status: 'reversed', reversedAt: now, note }
        : {
            status: plan.status,
            amount: plan.net,
            returnedBase: plan.returnedBase,
            deliveredAt: plan.deliveredAt,
            releaseAt: plan.releaseAt,
            availableAt: plan.status === 'available' ? now : null,
            reversedAt: null,
            note: plan.returnedBase > 0 ? note : '',
          };
    const moved = await CommissionTransaction.findOneAndUpdate({ _id: row._id, status: row.status, amount: row.amount, updatedAt: row.updatedAt }, { $set: set }, { returnDocument: 'after' }).lean();
    if (!moved) continue;
    if (plan.status === 'reversed') await giveBackBoost(row, -1);
    else if (row.status === 'reversed') await giveBackBoost(row, 1);
    return { row: moved, order, shrunk };
  }
  throw new Error(`Commission of order ${orderId} kept changing`);
};

/** Orders whose returns window has ended: make their commission available, unless a return is still open. */
export const releaseDue = async (partnerId = null, now = new Date()) => {
  const due = await CommissionTransaction.find({
    kind: 'order',
    status: 'holding',
    review: { $ne: 'open' },
    $or: [{ releaseAt: null }, { releaseAt: { $lte: now } }],
    ...(partnerId ? { partner: oid(partnerId) } : {}),
  })
    .select('order')
    .lean();
  let released = 0;
  for (const { order } of due) {
    const done = await settleOrder(order, now);
    if (done?.row?.status === 'available') released += 1;
  }
  return released;
};

/** Safety net: settle every order still on its way or inside its returns window, in case an event was missed. */
export const settleOpenOrders = async (now = new Date()) => {
  for (const orderId of await CommissionTransaction.distinct('order', { kind: 'order', status: { $in: ['pending', 'holding'] } })) await settleOrder(orderId, now);
};

const reviewed = (orderIds, review) => (orderIds.length ? CommissionTransaction.distinct('order', { order: { $in: orderIds }, kind: 'order', review }) : []);

/** Which of these orders can still change: a return in progress, or the team's review. */
export const withOpenReturn = async (orderIds) => {
  const returns = orderIds.length ? ReturnRequest.distinct('order', { order: { $in: orderIds }, refundStatus: { $in: OPEN_RETURN } }) : [];
  return new Set((await Promise.all([returns, reviewed(orderIds, 'open')])).flat().map(String));
};

/** Sales the team refused count for no prize, challenge or campaign. */
export const withoutRefused = async (orders) => {
  const refused = new Set((await reviewed(orders.map((o) => o._id), 'refused')).map(String));
  return refused.size ? orders.filter((o) => !refused.has(String(o._id))) : orders;
};

/** The order can no longer come back: delivered, past the returns window, with no return or review in progress. */
export const isSettled = (order, open, now = new Date()) =>
  DELIVERED.includes(order.orderStatus) && Boolean(order.deliveredAt) && +getReturnWindowEnd(order.deliveredAt) <= +now && !open.has(String(order._id));
