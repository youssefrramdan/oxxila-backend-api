import assert from 'node:assert/strict';
import test from 'node:test';
import { planOrderRow } from '../src/services/partners/ledger.js';
import { accountKey, addressKey, levelOf, orderSignals, rateSignals, riskRules, scoreOf, sharedBetween } from '../src/services/partners/risk.js';

const G = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const D = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const now = new Date('2026-12-24T12:00:00Z');
const rules = riskRules({});
const address = (addressLine, phone = '01011111111') => ({ governorateId: G, districtId: D, addressLine, phone });
const partner = {
  _id: 'p1',
  phone: '01099999998',
  phones: ['01099999998', '01055555555'],
  addresses: [{ governorate: { id: G }, district: { id: D }, addressLine: '12 شارع النصر، الدور 3', phone: '01055555555' }],
  partner: { payoutMethods: [{ type: 'wallet', account: '01077777777' }] },
};
const order = (more = {}) => ({ _id: 'o1', user: null, shippingAddress: address('5 شارع الجلاء'), createdAt: now, ...more });
const names = (input) => orderSignals({ partner, rules, ...input }).map((s) => s.rule);

test('a clean order has no findings, for a guest and for an account', () => {
  assert.deepEqual(names({ order: order(), nearby: [order()] }), []);
  assert.deepEqual(names({ order: order({ user: 'u1' }), buyer: { phone: '01022222222', phones: ['01022222222'] } }), []);
});

test('same district and street but another building is not the same address', () => {
  assert.deepEqual(names({ order: order({ shippingAddress: address('14 شارع النصر الدور 3') }) }), []);
  assert.equal(addressKey(address('شارع النصر')), null);
  assert.equal(addressKey(address('مدينة نصر بجوار المسجد')), null);
});

test('the same address typed another way is found, and is not enough to hold', () => {
  const found = orderSignals({ partner, rules, order: order({ shippingAddress: address('١٢ ش النصر - الدور ٣') }) });
  assert.deepEqual(found.map((s) => s.rule), ['address']);
  assert.equal(levelOf(scoreOf(found)), 'medium');
});

test('the partner phone or wallet on the order is high, however it is typed', () => {
  for (const [phone, rule] of [['+201099999998', 'phone'], ['01077777777', 'wallet']]) {
    const found = orderSignals({ partner, rules, order: order({ shippingAddress: address('5 شارع الجلاء', phone) }) });
    assert.deepEqual(found.map((s) => s.rule), [rule]);
    assert.equal(levelOf(scoreOf(found)), 'high');
  }
});

test('a number the partner once sent a gift to is a weaker sign', () => {
  const found = orderSignals({ partner, rules, order: order({ shippingAddress: address('5 شارع الجلاء', '01055555555') }) });
  assert.deepEqual([found[0].rule, levelOf(scoreOf(found))], ['phoneUsed', 'medium']);
});

test('one customer again and again; different customers are fine; an empty limit is off', () => {
  const mine = [1, 2, 3].map((n) => order({ _id: `o${n}` }));
  const others = [1, 2, 3].map((n) => order({ _id: `x${n}`, shippingAddress: address(`${n}0 شارع الهرم`, `0101111112${n}`) }));
  assert.deepEqual(names({ order: mine[0], nearby: mine.slice(0, 2) }), []);
  assert.deepEqual(names({ order: mine[0], nearby: mine }), ['repeat']);
  assert.deepEqual(names({ order: others[0], nearby: others }), []);
  assert.deepEqual(names({ order: mine[0], nearby: mine, rules: riskRules({ partnerRisk: { sameCustomerOrders: null } }) }), []);
});

test('rates wait for enough finished orders and only count over the limit', () => {
  const many = (n, orderStatus, more = {}) => Array.from({ length: n }, () => ({ orderStatus, ...more }));
  const ok = (n) => many(n, 'delivered', { deliveredAt: now });
  assert.deepEqual(rateSignals(many(9, 'cancelled'), rules), []);
  assert.deepEqual(rateSignals([...ok(7), ...many(3, 'cancelled')], rules), []);
  assert.deepEqual(rateSignals([...ok(5), ...many(4, 'cancelled'), ...many(50, 'pending')], rules), []);
  const [cancel] = rateSignals([...ok(6), ...many(4, 'cancelled')], rules);
  assert.deepEqual([cancel.rule, cancel.value, cancel.count, cancel.total], ['cancelRate', 40, 4, 10]);
  const refused = rateSignals([...ok(5), ...many(3, 'returned'), ...many(2, 'cancelled', { fulfillment: { attempts: 2 } })], rules);
  assert.deepEqual(refused.map((s) => [s.rule, s.value]), [['refuseRate', 50]]);
  assert.deepEqual(rateSignals([...ok(6), ...many(4, 'returned', { deliveredAt: now })], rules).map((s) => s.rule), ['returnRate']);
});

test('two partners: a shared wallet is found once, a wallet and InstaPay on one number are the same', () => {
  const other = { _id: 'p2', phone: '01033333333', partner: { payoutMethods: [{ type: 'instapay', account: '+20 107 777 7777' }] } };
  const third = { _id: 'p3', phone: '01044444444', partner: { payoutMethods: [{ type: 'bank', account: 'EG12 3456' }] } };
  assert.deepEqual([...sharedBetween([other, partner, third]).keys()], ['pair:p1:p2:wallet']);
  assert.equal(accountKey({ type: 'bank', account: 'eg12-3456' }), accountKey({ type: 'bank', account: 'EG12 3456' }));
});

test('a commission under review never becomes available; released follows the date; refused pays nothing', () => {
  const sold = { orderStatus: 'delivered', deliveredAt: new Date('2026-11-01T00:00:00Z'), subtotal: 200, discountAmount: 0, createdAt: new Date('2026-10-30T00:00:00Z') };
  const row = { status: 'holding', amount: 40, base: 200, rate: 20 };
  const status = (review) => planOrderRow({ row: { ...row, review }, order: sold, now }).status;
  assert.deepEqual([status('open'), status('released'), status(null), status('refused')], ['holding', 'available', 'available', 'reversed']);
  const paid = planOrderRow({ row: { ...row, status: 'available', review: 'refused' }, order: sold, now });
  assert.deepEqual([paid.status, paid.net], ['available', 0]);
});
