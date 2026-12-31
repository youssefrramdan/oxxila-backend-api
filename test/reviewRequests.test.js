// The email that asks for a review after delivery: who gets it, about what, and in what words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ASK_AFTER_DAYS, ASK_UNTIL_DAYS, dueFilter, planRequest } from '../src/services/reviewRequests.js';
import reviewRequestTemplate from '../src/utils/emailTemplates/reviewRequestTemplate.js';

const DAY = 86400000;
const item = (product, extra = {}) => ({ product, name: `P ${product}`, nameEn: `P ${product}`, nameAr: `م ${product}`, image: null, ...extra });
const base = (over = {}) => ({
  order: { locale: 'ar', items: [item('a'), item('b')] },
  user: { email: 'x@gmail.com', role: 'user', active: true },
  products: [{ _id: 'a', slug: 'aa', isActive: true }, { _id: 'b', slug: 'bb', isActive: true }],
  reviewed: [], asked: [], ...over,
});

test('orders are asked about between one and two weeks after delivery', () => {
  const now = new Date('2027-01-20T12:00:00Z');
  const { deliveredAt, orderStatus, pr } = dueFilter(now);
  assert.equal(+now - +deliveredAt.$lte, ASK_AFTER_DAYS * DAY);
  assert.equal(+now - +deliveredAt.$gt, ASK_UNTIL_DAYS * DAY);
  assert.deepEqual([orderStatus, pr], ['delivered', null]);
});

test('every product once, without those reviewed, asked about before or no longer sold', () => {
  assert.deepEqual(planRequest(base()).items.map((i) => i.url.replace(/^https?:\/\/[^/]+/, '')), ['/products/aa?review=1', '/products/bb?review=1']);
  assert.equal(planRequest(base({ order: { items: [item('a'), item('a')] } })).items.length, 1);
  assert.equal(planRequest(base({ reviewed: ['a'] })).items.length, 1);
  assert.equal(planRequest(base({ reviewed: ['a'], asked: ['b'] })).skip, 'nothing_to_review');
  assert.equal(planRequest(base({ products: [{ _id: 'a', slug: 'aa', isActive: false }] })).skip, 'nothing_to_review');
});

test('English orders open the English page', () => {
  assert.match(planRequest(base({ order: { locale: 'en', items: [item('a')] } })).items[0].url, /\/en\/products\/aa\?review=1$/);
});

test('guests are asked too; partners, the team and orders without an address are not', () => {
  assert.equal(planRequest(base({ user: null, order: { guest: { email: 'g@gmail.com' }, items: [item('a')] } })).to, 'g@gmail.com');
  assert.equal(planRequest(base({ user: null, order: { items: [item('a')] } })).skip, 'no_email');
  assert.equal(planRequest(base({ user: { email: 'x@gmail.com', partner: { isPartner: true } } })).skip, 'not_a_customer');
  assert.equal(planRequest(base({ user: { email: 'x@gmail.com', role: 'admin' } })).skip, 'not_a_customer');
});

test('the email asks for an honest opinion, offers nothing for it and escapes names', () => {
  for (const locale of ['ar', 'en']) {
    const { subject, html, text } = reviewRequestTemplate({ locale, name: '<b>x', orderId: 'abcdef1234567890', items: [{ ...item('a'), url: 'https://x.test/p?review=1' }] });
    assert.ok(subject);
    assert.ok(!html.includes('<b>x'));
    assert.ok(html.includes('https://x.test/p?review=1') && text.includes('https://x.test/p?review=1'));
    assert.match(text, locale === 'ar' ? /إيجابيًا كان أو سلبيًا/ : /good or bad/);
    assert.doesNotMatch(text, /discount|points|gift|خصم|نقاط|هدية|5 stars|خمس نجوم/i);
  }
});
