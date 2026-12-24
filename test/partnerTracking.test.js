import assert from 'node:assert/strict';
import test from 'node:test';
import { attributionRules, cleanVisitor, decide, isOwnOrder, isSelfSale, ownerOfSale } from '../src/services/partners/attribution.js';
import { conversionOf } from '../src/services/partners/tracking.js';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const now = new Date('2026-12-24T12:00:00Z');
const click = (partner, daysAgo) => ({ _id: 'c1', partner, lastAt: new Date(+now - daysAgo * 86_400_000), via: 'ig' });
const rules = attributionRules({});
const who = (input) => {
  const r = decide({ rules, now, ...input });
  return r && [r.partner, r.reason];
};

test('defaults: thirty days, the code wins', () => assert.deepEqual(rules, { windowDays: 30, winner: 'code' }));

test('code only, link only, both the same, neither', () => {
  assert.deepEqual(who({ codePartner: A }), [A, 'code']);
  assert.deepEqual(who({ click: click(A, 3) }), [A, 'link']);
  assert.deepEqual(who({ codePartner: A, click: click(A, 3) }), [A, 'code_and_link']);
  assert.equal(who({}), null);
});

test('link of one partner and code of another: the setting decides, both are kept', () => {
  assert.deepEqual(who({ codePartner: B, click: click(A, 1) }), [B, 'code_over_link']);
  const r = decide({ codePartner: B, click: click(A, 1), rules: { windowDays: 30, winner: 'link' }, now });
  assert.deepEqual([r.partner, r.reason, r.codePartner, r.linkPartner], [A, 'link_over_code', B, A]);
});

test('a link older than the window brings nothing, a code has no window', () => {
  assert.deepEqual(who({ click: click(A, 30) }), [A, 'link']);
  assert.deepEqual(who({ click: click(A, 30.01) }), [null, 'link_expired']);
  assert.deepEqual(who({ codePartner: B, click: click(A, 31) }), [B, 'code']);
  assert.equal(who({ click: click(A, 0), rules: { windowDays: 0, winner: 'code' } }), null);
});

test('orders from before attribution was kept belong to the code; an expired link belongs to nobody', () => {
  assert.equal(ownerOfSale({ couponOwner: A }), A);
  assert.equal(ownerOfSale({ couponOwner: A, attribution: { partner: B } }), B);
  assert.equal(ownerOfSale({ couponOwner: null, attribution: { partner: null } }), null);
  assert.equal(ownerOfSale(null), null);
});

test('own orders: by account, or by phone without one', () => {
  const partner = { _id: A, phone: '01012345678', phones: ['01112345678'] };
  assert.equal(isOwnOrder(partner, { userId: A }), true);
  assert.equal(isOwnOrder(partner, { userId: B, phone: '01012345678' }), false);
  assert.equal(isOwnOrder(partner, { phone: '01112345678' }), true);
  assert.equal(isOwnOrder(partner, { phone: '01212345678' }), false);
  assert.equal(isSelfSale({ user: A, couponOwner: A }), true);
  assert.equal(isSelfSale({ user: null, couponOwner: null }), false);
  assert.equal(isSelfSale({ user: null, attribution: { partner: A, self: true } }), true);
});

test('a visitor id is letters, digits and dashes only', () => {
  assert.equal(cleanVisitor('0123456789abcdef0123456789abcdef'), '0123456789abcdef0123456789abcdef');
  for (const bad of [{ $gt: '' }, 'short', 'x'.repeat(41), '0123456789abcdef<', null]) assert.equal(cleanVisitor(bad), null);
});

test('conversion is visitors who bought, never over 100%', () => {
  assert.equal(conversionOf({ visitors: 0, buyers: 0 }), null);
  assert.equal(conversionOf({ visitors: 3, buyers: 1 }), 33.3);
});
