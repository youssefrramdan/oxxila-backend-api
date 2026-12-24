// Withdrawals and the owner's limits: permissions, transfer numbers, how a discount and a commission are cut, the margin.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { normalizePermissions } from '../src/constants/adminTabs.js';
import LoyaltySettings from '../src/models/LoyaltySettings.js';
import { capsOf, discountLimit, levelsOverCaps, marginOf, rateLimit, shownRate, underCap } from '../src/services/partners/caps.js';
import { checkReceipt } from '../src/services/partners/content/storage.js';
import { referenceKeyOf } from '../src/services/partners/payouts.js';
import { fitDiscounts } from '../src/utils/orderDiscounts.js';
import { evaluatePromotions } from '../src/utils/promotions.js';

const caps = (over = {}) => ({ commission: null, discount: null, total: null, margin: null, ...over });
const promo = (off) => () => ({ promotionDiscount: off, freeShipping: false, summary: {} });

test('a role from before the split keeps both payout permissions; an edited one keeps only what it was given', () => {
  assert.equal(normalizePermissions({ partnerPayouts: { read: true, update: true } }).partnerTransfers.update, true);
  assert.equal(normalizePermissions({ loyalty: { update: true } }).partnerTransfers.update, true);
  const split = normalizePermissions({ partnerPayouts: { update: true }, partnerTransfers: { update: false } });
  assert.deepEqual([split.partnerPayouts.update, split.partnerTransfers.update], [true, false]);
});

test('one transfer number however it is typed', () => {
  assert.equal(referenceKeyOf(' FT 123-45 '), referenceKeyOf('ft12345'));
  assert.notEqual(referenceKeyOf('FT12345'), referenceKeyOf('FT12346'));
  assert.equal(referenceKeyOf('--'), '');
});

test('no limits: nothing changes', () => {
  const off = capsOf({});
  assert.equal(discountLimit(off, 1000), null);
  assert.equal(rateLimit(off, { subtotal: 1000, discountAmount: 100 }), null);
  assert.equal(underCap(35, null), 35);
  assert.equal(fitDiscounts({ full: 100, limit: null, evaluate: promo(950) }).couponDiscount, 100);
});

test('the code is cut to fit next to the store promotion, the promotion never is', () => {
  const fit = (full, off, limit) => fitDiscounts({ full, limit, evaluate: promo(off) });
  assert.equal(fit(100, 50, 200).couponDiscount, 100);
  assert.deepEqual([fit(100, 150, 200).couponDiscount, fit(100, 150, 200).capped], [50, true]);
  assert.equal(fit(100, 300, 200).couponDiscount, 0);
  assert.equal(fit(100, 300, 200).promotions.promotionDiscount, 300);
});

test('a promotion that comes back when the code gets smaller is counted too', () => {
  // 15% off from 950: out of reach at a 100 coupon, reached once the coupon is cut.
  const active = { all: [{ _id: 'p', type: 'percentOff', discountPercent: 15, minSubtotal: 950, scope: 'all' }] };
  const evaluate = (coupon) => evaluatePromotions(active, { lines: [{ product: 'x', price: 1000, quantity: 1 }], subtotal: 1000, otherDiscount: coupon });
  const done = fitDiscounts({ full: 100, limit: 50, evaluate });
  assert.deepEqual([done.couponDiscount, done.promotions.promotionDiscount], [0, 150]);
});

test('the commission takes what the total leaves after the discount, to the piaster', () => {
  for (const [subtotal, discountAmount, total] of [[1000, 100, 25], [333.33, 33.33, 27], [799.99, 0, 19.5], [1000, 300, 25]]) {
    const rate = Math.min(90, rateLimit(caps({ total }), { subtotal, discountAmount }));
    const commission = Math.round((subtotal - discountAmount) * rate) / 100;
    assert.ok(discountAmount + commission <= Math.max(discountAmount, (subtotal * total) / 100) + 0.005, `${subtotal} ${discountAmount} ${total}`);
  }
  assert.equal(rateLimit(caps({ total: 25 }), { subtotal: 1000, discountAmount: 300 }), 0);
  assert.equal(rateLimit(caps({ total: 28 }), { subtotal: 1000, discountAmount: 100 }), 20);
  assert.equal(rateLimit(caps({ commission: 18, total: 28 }), { subtotal: 1000, discountAmount: 100 }), 18);
  assert.equal(discountLimit(caps({ discount: 15, total: 12 }), 1000), 120);
});

test('partners are never shown more than the commission limit, and the levels over it are named', () => {
  const settings = { partnerCaps: { commission: 25, total: 35 }, partnersHub: { tiersEnabled: true }, partnerTiers: [{ key: 'basic', commissionRate: 20, customerDiscount: 10 }, { key: 'diamond', commissionRate: 30, customerDiscount: 15 }] };
  assert.equal(shownRate(settings, 30), 25);
  assert.deepEqual(levelsOverCaps(settings).map((t) => [t.key, t.over]), [['diamond', ['commission', 'total']]]);
});

test('the starting limits cut no level on a normal order, and stop a big promotion at half the price', () => {
  const settings = new LoyaltySettings({ partnersHub: { tiersEnabled: true } });
  assert.deepEqual(capsOf(settings), { commission: 35, discount: 40, total: 50, margin: 20 });
  assert.deepEqual(levelsOverCaps(settings), []);
  const start = capsOf(settings);
  for (const { commissionRate, customerDiscount } of settings.partnerTiers) {
    const off = 300 * customerDiscount / 100;
    assert.ok(off <= discountLimit(start, 300));
    assert.ok(commissionRate + 5 <= rateLimit(start, { subtotal: 300, discountAmount: off }));
  }
  // 3 × 300 on buy 2 get 1: 300 off, the 10% code gives 60 of its 90, the commission 90.
  const { couponDiscount } = fitDiscounts({ full: 90, limit: discountLimit(start, 900), evaluate: promo(300) });
  assert.equal(couponDiscount, 60);
  assert.equal(rateLimit(start, { subtotal: 900, discountAmount: 360 }), 16.66);
  assert.equal(capsOf(new LoyaltySettings({ partnerCaps: { total: null } })).total, null);
});

test('margin: goods and commission off the sale, unknown when a cost is missing', () => {
  assert.equal(marginOf({ revenue: 900, commission: 180, lines: [{ unitCost: 90, quantity: 5 }] }), 30);
  assert.equal(marginOf({ revenue: 900, commission: 180, lines: [{ unitCost: 90, quantity: 5 }, { unitCost: null, quantity: 1 }] }), null);
  assert.equal(marginOf({ revenue: 0, commission: 0, lines: [{ unitCost: 1, quantity: 1 }] }), null);
});

test('a receipt must really be a picture or a PDF', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-'));
  const file = (mimetype, bytes) => {
    const full = path.join(dir, `${Math.random()}`);
    fs.writeFileSync(full, bytes);
    return { path: full, mimetype, size: bytes.length };
  };
  await checkReceipt(file('application/pdf', Buffer.from('%PDF-1.7\n')));
  await checkReceipt(file('image/png', Buffer.from('89504e470d0a1a0a', 'hex')));
  await assert.rejects(checkReceipt(file('application/pdf', Buffer.from('<html><script>'))), { statusCode: 415 });
  await assert.rejects(checkReceipt(file('video/mp4', Buffer.from('....ftyp'))), { statusCode: 415 });
  await assert.rejects(checkReceipt({ ...file('image/png', Buffer.from('89504e47', 'hex')), size: 11 * 1024 * 1024 }), { statusCode: 413 });
  fs.rmSync(dir, { recursive: true });
});
