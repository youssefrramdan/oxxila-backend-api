// Changing the customers' invite discount must never touch what a partner's code gives.
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import Coupon from '../src/models/Coupon.js';
import User from '../src/models/User.js';
import { syncReferralCouponTerms } from '../src/utils/loyalty.js';

const partner = (id, extra) => ({ _id: id, referralCoupon: `c-${id}`, partner: { isPartner: true, ...extra } });
const PARTNERS = [partner('basic', { tier: 'basic' }), partner('gold', { tier: 'gold' }), partner('own', { tier: 'gold', discountValue: 25 })];
const GIVEN = [{ _id: 'given', referralCoupon: 'c-given' }];

/** Runs the sync over a small set of codes and returns the discount each one ends with. */
const run = async (settings) => {
  const codes = Object.fromEntries(['c-basic', 'c-gold', 'c-own', 'c-given', 'c-customer'].map((id) => [id, { discountType: 'percentage', discountValue: 99 }]));
  const seen = new Set();
  mock.method(User, 'find', (filter) => {
    const chain = { select: () => chain, lean: async () => (filter['partner.isPartner'] === true ? PARTNERS : GIVEN) };
    return chain;
  });
  mock.method(Coupon, 'updateMany', async (filter, { $set }) => {
    for (const id of Object.keys(codes)) {
      if (filter._id.$in ? filter._id.$in.includes(id) : !filter._id.$nin.includes(id)) {
        Object.assign(codes[id], $set);
        if ('discountValue' in $set) seen.add(id);
      }
    }
  });
  mock.method(Coupon, 'updateOne', async (filter, { $set }) => void Object.assign(codes[filter._id], $set));
  await syncReferralCouponTerms(settings);
  return { codes, bulk: [...seen] };
};
afterEach(() => mock.restoreAll());

const base = {
  referralDiscountType: 'percentage', referralDiscountValue: 5, referralMinOrder: 300,
  partnerTiers: [{ key: 'basic', customerDiscount: 10 }, { key: 'gold', customerDiscount: 15 }],
};

test('levels on: customers go to 5%, partners keep their level or their own discount', async () => {
  const { codes, bulk } = await run({ ...base, partnersHub: { tiersEnabled: true } });
  assert.equal(codes['c-customer'].discountValue, 5);
  assert.equal(codes['c-basic'].discountValue, 10);
  assert.equal(codes['c-gold'].discountValue, 15);
  assert.equal(codes['c-own'].discountValue, 25);
  assert.equal(codes['c-given'].discountValue, 99);
  assert.deepEqual(bulk, ['c-customer'], 'a partner code never passes through the general discount');
  for (const code of Object.values(codes)) assert.equal(code.minOrderAmount, 300);
});

test('levels off: a partner without a discount of their own follows the shared one', async () => {
  const { codes } = await run({ ...base, partnersHub: { tiersEnabled: false } });
  assert.deepEqual(['c-basic', 'c-gold', 'c-own'].map((id) => codes[id].discountValue), [5, 5, 25]);
});
