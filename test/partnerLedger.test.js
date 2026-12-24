// The partner money rules: src/services/partners/ledger.js and statement.js. No database.
import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { commissionAfterReturns, isSettled, planOrderRow, standing } from '../src/services/partners/ledger.js';
import { sliceStatement, withBalance } from '../src/services/partners/statement.js';
import { unitCostOf } from '../src/services/productCosts.js';
import { diffFields } from '../src/utils/adminActivity.js';
import { refundOf, returnedValue } from '../src/utils/returnValue.js';
import { getReturnWindowEnd } from '../src/utils/returnWindow.js';

const id = () => String(new mongoose.Types.ObjectId());
const DAY = 86_400_000;
const now = new Date('2026-12-24T10:00:00Z');
const ago = (days) => new Date(+now - days * DAY);
const A = id();
const B = id();
// 1000 of goods, 100 off: 900 is the base.
const order = (over = {}) => ({ orderStatus: 'delivered', paymentStatus: 'paid', subtotal: 1000, discountAmount: 100, deliveredAt: ago(3), ...over });
const row = (over = {}) => ({ status: 'pending', base: 900, rate: 20, amount: 180, ...over });
const back = (product, price, quantity = 1) => ({ product, price, quantity });

test('commission waits for the returns window after delivery, then becomes available', () => {
  assert.equal(planOrderRow({ row: row(), order: order({ orderStatus: 'shipped', deliveredAt: null }), now }).status, 'pending');
  const held = planOrderRow({ row: row(), order: order(), now });
  assert.equal(held.status, 'holding');
  assert.equal(held.net, 180);
  assert.equal(+held.releaseAt, +getReturnWindowEnd(ago(3)));
  assert.equal(planOrderRow({ row: row({ status: 'holding' }), order: order({ deliveredAt: ago(13) }), now }).status, 'holding');
  assert.equal(planOrderRow({ row: row({ status: 'holding' }), order: order({ deliveredAt: ago(15) }), now }).status, 'available');
});

test('an open return keeps the hold past the window', () => {
  assert.equal(planOrderRow({ row: row({ status: 'holding' }), order: order({ deliveredAt: ago(40) }), openReturn: true, now }).status, 'holding');
});

test('cancelled or returned before it is available: the row itself is reversed', () => {
  for (const o of [order({ orderStatus: 'cancelled', deliveredAt: null }), order({ orderStatus: 'returned' }), order({ paymentStatus: 'refunded' })]) {
    assert.equal(planOrderRow({ row: row({ status: 'holding' }), order: o, now }).status, 'reversed');
  }
});

test('a cancellation made by mistake and undone brings the commission back', () => {
  assert.equal(planOrderRow({ row: row({ status: 'reversed' }), order: order({ orderStatus: 'confirmed', deliveredAt: null }), now }).status, 'pending');
});

test('two partial returns add up, each at its share of the discount', () => {
  const partly = order({ orderStatus: 'partially_returned' });
  assert.equal(returnedValue(partly, [back(A, 200)]), 180);
  const once = planOrderRow({ row: row(), order: partly, returned: [back(A, 200)], now });
  assert.deepEqual([once.returnedBase, once.net], [180, 144]);
  const twice = planOrderRow({ row: row(), order: partly, returned: [back(A, 200), back(B, 300)], now });
  assert.deepEqual([twice.returnedBase, twice.net], [450, 90]);
});

test('returned after it was available: the row stays and the plan says what is left', () => {
  const plan = planOrderRow({ row: row({ status: 'available' }), order: order({ orderStatus: 'returned', deliveredAt: ago(30) }), now });
  assert.deepEqual([plan.status, plan.net, plan.dead], ['available', 0, true]);
  assert.equal(standing({ status: 'available', voidedAt: now }), 'reversed');
});

test('a boosted product takes its own rate with it when it comes back', () => {
  const boosted = row({ amount: 225, lines: [{ product: A, base: 450, rate: 30 }, { product: B, base: 450, rate: 20 }] });
  assert.equal(commissionAfterReturns(boosted, order(), []).amount, 225);
  assert.equal(commissionAfterReturns(boosted, order(), [back(A, 500)]).amount, 90);
  assert.equal(commissionAfterReturns(boosted, order(), [back(B, 250)]).amount, 180);
});

test('a prize counts an order only when it can no longer come back', () => {
  const o = { _id: id(), orderStatus: 'delivered', deliveredAt: ago(20) };
  assert.equal(isSettled(o, new Set(), now), true);
  assert.equal(isSettled(o, new Set([o._id]), now), false);
  assert.equal(isSettled({ ...o, deliveredAt: ago(5) }, new Set(), now), false);
  assert.equal(isSettled({ ...o, orderStatus: 'shipped' }, new Set(), now), false);
});

test('the statement runs in time order and its last balance is the sum of everything', () => {
  const rows = withBalance([
    { _id: '3', type: 'withdrawal', at: ago(2), amount: -150 },
    { _id: '1', type: 'order', at: ago(9), amount: 180.1 },
    { _id: '4', type: 'reversal', at: ago(1), amount: -180.1 },
    { _id: '2', type: 'challenge', at: ago(5), amount: 50.2 },
  ]);
  assert.deepEqual(rows.map((r) => r.balance), [180.1, 230.3, 80.3, -99.8]);
  const part = sliceStatement(rows, { from: ago(6), to: ago(1.5) });
  assert.deepEqual([part.opening, part.closing, part.in, part.out, part.rows.length], [180.1, 80.3, 50.2, -150, 2]);
  const typed = sliceStatement(rows, { type: 'withdrawal' });
  assert.deepEqual([typed.rows.length, typed.rows[0].balance, typed.closing], [1, 80.3, -99.8]);
});

test('a bundle costs its parts, and an unknown part leaves the cost unknown', () => {
  const costs = new Map([[A, 40], [B, 25]]);
  assert.equal(unitCostOf({ product: A }, costs), 40);
  assert.equal(unitCostOf({ product: id(), bundle: [{ product: A, quantity: 2 }, { product: B, quantity: 1 }] }, costs), 105);
  assert.equal(unitCostOf({ product: id(), bundle: [{ product: id(), quantity: 1 }] }, costs), null);
  assert.equal(unitCostOf({ product: id() }, costs), null);
});

test('the activity log keeps only what changed, before and after', () => {
  assert.deepEqual(diffFields({ rate: 20, notes: '' }, { rate: 25, notes: null }), { rate: { from: 20, to: 25 } });
  assert.equal(diffFields({ rate: 20 }, { rate: 20 }), null);
});

test('a refund gives back the price of the goods, never the shipping', () => {
  const order = { subtotal: 1000, discountAmount: 100, shippingPrice: 50, totalPrice: 950 };
  const items = (quantity) => [{ price: 200, quantity }];
  assert.equal(refundOf(order, items(2)), 360);
  assert.equal(refundOf(order, items(5)), 900);
  assert.equal(refundOf({ ...order, shippingPrice: 0, totalPrice: 900 }, items(2)), 360);
  // 100 paid with store credit: only the money part is given back, and never more than was paid.
  assert.equal(refundOf({ ...order, totalPrice: 850 }, items(5)), 800);
  assert.equal(refundOf({ ...order, totalPrice: 30 }, items(5)), 0);
});
