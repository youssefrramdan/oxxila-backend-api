// The public partners banners: texts from the dashboard, numbers only from the programme settings, no code of anyone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import SiteSettings from '../src/models/SiteSettings.js';
import { applyBanners, bannersView } from '../src/services/partners/banners.js';
import { programDiscount } from '../src/services/partners/program.js';

const code = (expected) => (error) => error.statusCode === 400 && error.code === expected;

test('nothing saved yet: both banners show, with the built-in texts', () => {
  const view = bannersView(undefined);
  assert.equal(view.home.enabled, true);
  assert.equal(view.home.showCode, true);
  assert.equal(view.page.averageOrder, 450);
  for (const key of ['title1Ar', 'title1En', 'codeAr', 'codeEn', 'image']) assert.equal(view.home[key], '');
});

test('a change touches only the fields that were sent', () => {
  const first = applyBanners(undefined, { home: { title1Ar: '  أهلاً  ', enabled: false }, page: { averageOrder: 600 } });
  assert.equal(first.home.title1Ar, 'أهلاً');
  const second = applyBanners(first, { home: { title1En: 'Hi' } });
  assert.deepEqual([second.home.title1Ar, second.home.title1En, second.home.enabled, second.page.averageOrder], ['أهلاً', 'Hi', false, 600]);
});

test('a typed percentage is refused in either script; the placeholders are welcome', () => {
  for (const text of ['خصم 10%', 'خصم ١٠٪', '% 10 off', 'Earn 20 % now']) {
    assert.throws(() => applyBanners(undefined, { home: { textAr: text } }), code('TYPED_PERCENT'), text);
  }
  assert.equal(applyBanners(undefined, { home: { textEn: '{discount} off, {rate} for you' } }).home.textEn, '{discount} off, {rate} for you');
  assert.throws(() => applyBanners(undefined, { home: { textEn: 'Use {code}' } }), code('BAD_PLACEHOLDER'));
});

test('wrong input is refused', () => {
  assert.throws(() => applyBanners(undefined, 'x'), code('BAD_BANNERS'));
  assert.throws(() => applyBanners(undefined, { home: { title1Ar: 'x'.repeat(81) } }), code('TOO_LONG'));
  assert.throws(() => applyBanners(undefined, { home: { enabled: 'yes' } }), code('BAD_FLAG'));
  assert.throws(() => applyBanners(undefined, { page: { averageOrder: 0 } }), code('BAD_NUMBER'));
});

test('a picture is uploaded or removed, never set to an address', () => {
  const saved = applyBanners(undefined, {}, { home: 'https://cdn/new.webp' });
  assert.equal(saved.home.image, 'https://cdn/new.webp');
  assert.equal(applyBanners(saved, { home: { image: 'https://elsewhere/x.png' } }).home.image, 'https://cdn/new.webp');
  assert.equal(applyBanners(saved, { home: { image: '' } }).home.image, '');
});

test('the model keeps every banner field', async () => {
  const input = { home: { perkProductsEn: 'Gifts', codeAr: 'كود خصم باسمك', showCode: false }, page: { leadEn: 'Lead', averageOrder: 700 } };
  const doc = new SiteSettings({ partnerBanners: applyBanners(undefined, input) });
  await doc.validate();
  assert.deepEqual(bannersView(doc.toObject().partnerBanners), applyBanners(undefined, input));
});

test('the public discount is what a new partner really gets', () => {
  const settings = {
    referralDiscountType: 'fixed',
    referralDiscountValue: 50,
    partnerTiers: [{ key: 'basic', customerDiscount: 12 }, { key: 'gold', customerDiscount: 20 }],
    partnersHub: { tiersEnabled: false },
  };
  assert.deepEqual(programDiscount(settings), { type: 'fixed', value: 50 });
  settings.partnersHub.tiersEnabled = true;
  assert.deepEqual(programDiscount(settings), { type: 'percentage', value: 12 });
});
