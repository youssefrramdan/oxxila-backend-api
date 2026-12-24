import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFixedPage, buildProductPage, shorten } from '../src/services/seo/meta.js';
import { renderHtml } from '../src/services/seo/html.js';
import { findPage } from '../src/services/seo/pages.js';
import { splitLang, localPath } from '../src/services/seo/site.js';

process.env.CLIENT_URL = 'https://www.example.com/';

const TEMPLATE = `<!doctype html><html lang="ar" dir="rtl" data-theme="light"><head><title>Old</title>
<meta name="description" content="old" /></head><body><div id="root"><p>x</p></div></body></html>`;

const product = (over = {}) => ({
  _id: '6a7c34d6509c823f383da616', nameEn: 'Cleanser 250ml', nameAr: 'غسول – 250 مل.', slug: 'cleanser-250ml',
  images: ['https://res.cloudinary.com/a/image/upload/v1/x.png'], price: 255, priceAfterDiscount: null, offerEndsAt: null,
  description: 'A **gentle** cleanser', descriptionAr: '**غسول** لطيف', stock: 4, ratingsAverage: null, ratingsQuantity: 0, ...over,
});
const node = (page, type) => page.jsonLd['@graph'].find((n) => n['@type'] === type);

test('addresses split into language and path', () => {
  assert.deepEqual(splitLang('/en/shop/'), { lang: 'en', path: '/shop' });
  assert.deepEqual(splitLang('/en'), { lang: 'en', path: '/' });
  assert.deepEqual(splitLang('/english'), { lang: 'ar', path: '/english' });
  assert.equal(localPath('/', 'en'), '/en');
  assert.equal(findPage('/home').key, 'home');
  assert.equal(findPage('/categories/skin-care').key, 'categories');
  assert.equal(findPage('/account'), null);
});

test('each language of a product has its own canonical, title and h1', () => {
  const ar = buildProductPage({ product: product(), faqs: [], settings: {}, lang: 'ar' });
  const en = buildProductPage({ product: product(), faqs: [], settings: {}, lang: 'en' });
  assert.equal(ar.canonical, 'https://www.example.com/products/cleanser-250ml');
  assert.equal(en.canonical, 'https://www.example.com/en/products/cleanser-250ml');
  assert.notEqual(ar.title, en.title);
  assert.equal(ar.h1, 'غسول – 250 مل');
  assert.deepEqual(ar.alternates, en.alternates);
  assert.equal(en.description, 'A gentle cleanser');
});

test('the offer follows the live price and stock, in EGP', () => {
  const soon = new Date(Date.now() + 86400000);
  const sale = node(buildProductPage({ product: product({ priceAfterDiscount: 200, offerEndsAt: soon }), settings: {}, lang: 'ar' }), 'Product');
  assert.equal(sale.offers.price, '200.00');
  assert.equal(sale.offers.priceCurrency, 'EGP');
  assert.ok(sale.offers.priceValidUntil);
  const over = node(buildProductPage({ product: product({ priceAfterDiscount: 200, offerEndsAt: new Date(0), stock: 0 }), settings: {}, lang: 'ar' }), 'Product');
  assert.equal(over.offers.price, '255.00');
  assert.match(over.offers.availability, /OutOfStock$/);
});

test('ratings appear only when there are real reviews', () => {
  assert.equal(node(buildProductPage({ product: product(), settings: {}, lang: 'ar' }), 'Product').aggregateRating, undefined);
  const rated = node(buildProductPage({ product: product({ ratingsAverage: 4.5, ratingsQuantity: 2 }), settings: {}, lang: 'ar' }), 'Product');
  assert.equal(rated.aggregateRating.reviewCount, 2);
});

test('FAQ data on /en needs English text', () => {
  const faqs = [{ question: 'س', answer: 'ج' }, { question: 'س٢', answer: 'ج٢', questionEn: 'Q', answerEn: 'A' }];
  assert.equal(node(buildProductPage({ product: product(), faqs, settings: {}, lang: 'ar' }), 'FAQPage').mainEntity.length, 2);
  assert.equal(node(buildProductPage({ product: product(), faqs, settings: {}, lang: 'en' }), 'FAQPage').mainEntity.length, 1);
  assert.equal(node(buildProductPage({ product: product(), faqs: [faqs[0]], settings: {}, lang: 'en' }), 'FAQPage'), undefined);
});

test('dashboard texts win over the defaults, one field at a time', () => {
  const settings = { seo: { pages: [{ key: 'shop', titleAr: 'عنوان جديد', titleEn: '' }] } };
  assert.equal(buildFixedPage({ key: 'shop', settings, lang: 'ar' }).title, 'عنوان جديد');
  assert.match(buildFixedPage({ key: 'shop', settings, lang: 'en' }).title, /Shop Skin Care/);
});

test('the page is written into the template safely', () => {
  const page = buildProductPage({
    product: product({ description: 'costs $& </script><script>alert(1)</script>', nameEn: 'A "B" <C>' }), faqs: [], settings: {}, lang: 'en',
  });
  const html = renderHtml(TEMPLATE, page);
  assert.match(html, /<html lang="en" dir="ltr"/);
  assert.equal(html.match(/<title>/g).length, 1);
  assert.equal(html.match(/rel="canonical"/g).length, 1);
  assert.equal(html.match(/<h1>/g).length, 1);
  assert.ok(!html.includes('<script>alert'));
  assert.ok(html.includes('costs $&amp;'));
  JSON.parse(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(html)[1]);
});

test('the page carries its product for the app, and nothing in it can end the script', () => {
  const page = buildProductPage({ product: product(), faqs: [], settings: {}, lang: 'ar' });
  const data = { slug: 'x', description: '$& </script><script>alert(1)</script>' };
  const html = renderHtml(TEMPLATE, page, { product: data });
  assert.ok(!html.includes('<script>alert'));
  assert.deepEqual(JSON.parse(/<script type="application\/json" id="page-product">([\s\S]*?)<\/script>/.exec(html)[1]), data);
  assert.ok(!renderHtml(TEMPLATE, page).includes('page-product'));
});

test('descriptions are cut at a word', () => {
  const out = shorten('كلمة '.repeat(80));
  assert.ok(out.length <= 160 && out.endsWith('كلمة…'));
});
