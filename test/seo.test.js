import test from 'node:test';
import assert from 'node:assert/strict';
import District from '../src/models/District.js';
import FAQ from '../src/models/FAQ.js';
import Governorate from '../src/models/Governorate.js';
import Product from '../src/models/Product.js';
import Review from '../src/models/Review.js';
import SiteSettings from '../src/models/SiteSettings.js';
import Offer from '../src/models/Offer.js';
import { resolvePage } from '../src/services/seo/index.js';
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

test('the offer says what delivery costs, how long it takes and how returns work', () => {
  const offer = (over) => node(buildProductPage({ product: product(), settings: { delivery: { minDays: 2, maxDays: 4 } }, lang: 'en', ...over }), 'Product').offers;
  const { shippingDetails: ship, hasMerchantReturnPolicy: back } = offer({ maxShipping: 190 });
  assert.deepEqual(ship.shippingRate, { '@type': 'MonetaryAmount', maxValue: 190, currency: 'EGP' });
  assert.deepEqual([ship.deliveryTime.handlingTime.minValue, ship.deliveryTime.handlingTime.maxValue, ship.deliveryTime.transitTime.maxValue], [1, 2, 4]);
  assert.deepEqual([back.applicableCountry, back.merchantReturnDays, back.merchantReturnLink], ['EG', 14, 'https://www.example.com/en/docs#refund-policy']);
  assert.ok(!('returnFees' in back), 'the policy does not say who pays, so neither do we');
  assert.ok(!('shippingRate' in offer({}).shippingDetails), 'no price is made up');
});

test('the category goes to Google in its own terms, never in Arabic', () => {
  const ld = (category) => node(buildProductPage({ product: product({ category }), settings: {}, lang: 'ar' }), 'Product').category;
  const [code, name] = ld({ slug: 'skin-care', name: 'Skin Care', nameAr: 'العناية بالبشرة' });
  assert.deepEqual([code['@type'], code.codeValue, name], ['CategoryCode', '567', 'Skin Care']);
  assert.deepEqual(ld({ slug: 'hair', name: 'Hair', nameAr: 'الشعر' }), ['Hair']);
  assert.equal(ld({ slug: 'x', name: 'الشعر' }), undefined);
});

test('every page links to the other main pages, in its own language', () => {
  const hrefs = (page) => [...renderHtml(TEMPLATE, page).matchAll(/<li><a href="https:\/\/www\.example\.com([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs(buildProductPage({ product: product(), settings: {}, lang: 'en' })), ['/en', '/en/shop', '/en/categories', '/en/docs', '/en/legal', '/en/partners']);
  assert.deepEqual(hrefs(buildFixedPage({ key: 'legal', settings: {}, lang: 'ar' })), ['/', '/shop', '/categories', '/docs', '/partners']);
  assert.deepEqual(hrefs(buildFixedPage({ key: 'shop', settings: {}, products: [product()], lang: 'ar' }))[0], '/products/cleanser-250ml');
});

test('the company data links the TikTok account', () => {
  const org = node(buildProductPage({ product: product(), settings: { social: { tiktok: 'https://www.tiktok.com/@shop' } }, lang: 'ar' }), 'Organization');
  assert.ok(org.sameAs.includes('https://www.tiktok.com/@shop'));
});

const review = (over = {}) => ({
  _id: 'r1', rating: 5, title: 'ممتاز', comment: 'فرق معايا </script>', createdAt: new Date('2026-12-20T10:00:00Z'),
  user: { _id: 'u1', name: 'منى أحمد', email: 'mona@example.com', phone: '01000000000' }, ...over,
});

test('a product with reviews carries its rating and the reviews on the page', () => {
  const page = buildProductPage({
    product: product(), rating: { ratingsAverage: 4.5, ratingsQuantity: 2 },
    reviews: [review(), review({ _id: 'r2', rating: 4, title: '', user: null })], settings: {}, lang: 'ar',
  });
  const html = renderHtml(TEMPLATE, page);
  const graph = JSON.parse(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(html)[1])['@graph'];
  const ld = graph.find((n) => n['@type'] === 'Product');
  assert.deepEqual(ld.aggregateRating, { '@type': 'AggregateRating', ratingValue: 4.5, reviewCount: 2, bestRating: 5, worstRating: 1 });
  // The second review counts, but its account is gone: no author, so it is not quoted.
  assert.deepEqual(ld.review, [{
    '@type': 'Review', author: { '@type': 'Person', name: 'منى أحمد' }, datePublished: '2026-12-20T10:00:00.000Z',
    name: 'ممتاز', reviewBody: 'فرق معايا </script>', reviewRating: { '@type': 'Rating', ratingValue: 5, bestRating: 5, worstRating: 1 },
  }]);
  assert.ok(html.includes('4.5 / 5 (2)'));
  assert.ok(!/mona@example|01000000000/.test(html));
});

test('a product without reviews has neither field, whatever rating is stored on it', () => {
  const stored = product({ ratingsAverage: 4.9, ratingsQuantity: 120 });
  const page = buildProductPage({ product: stored, rating: { ratingsAverage: 0, ratingsQuantity: 0 }, reviews: [], settings: {}, lang: 'ar' });
  const ld = node(page, 'Product');
  assert.ok(!('aggregateRating' in ld) && !('review' in ld));
  assert.ok(!renderHtml(TEMPLATE, page).includes('/ 5'));
});

test('the page asks only for reviews shoppers can see, fresh on every request', async (t) => {
  const chain = (result) => new Proxy({}, { get: (_, key) => (key === 'lean' ? async () => result : () => chain(result)) });
  let shown = [review(), review({ _id: 'r2', rating: 4 })];
  const filters = [];
  t.mock.method(SiteSettings, 'getSingleton', async () => ({ toObject: () => ({}) }));
  t.mock.method(Product, 'findOne', () => chain(product()));
  t.mock.method(Offer, 'find', async () => []);
  t.mock.method(FAQ, 'find', () => chain([]));
  t.mock.method(Governorate, 'find', () => chain([{ _id: 'g1', shippingPrice: 69 }, { _id: 'g2', shippingPrice: 170 }]));
  t.mock.method(District, 'findOne', () => chain({ shippingPrice: 190 }));
  t.mock.method(Review, 'find', (filter) => (filters.push(filter), chain(shown)));
  t.mock.method(Review, 'aggregate', async ([{ $match }]) => {
    filters.push($match);
    return shown.length ? [{ ratingsQuantity: shown.length, ratingsAverage: shown.reduce((sum, r) => sum + r.rating, 0) / shown.length }] : [];
  });
  const productNode = async () => node((await resolvePage('/products/cleanser-250ml')).page, 'Product');

  const rated = await productNode();
  assert.equal(rated.aggregateRating.ratingValue, 4.5);
  assert.equal(rated.review.length, 2);
  assert.equal(rated.offers.shippingDetails.shippingRate.maxValue, 190);
  assert.ok(filters.length === 2 && filters.every((filter) => filter.isVisible === true));

  shown = []; // hidden or deleted by the team
  const empty = await productNode();
  assert.ok(!('aggregateRating' in empty) && !('review' in empty));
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

test('the main photo is asked for before the scripts, on its own page only', async () => {
  const { renderHtml } = await import('../src/services/seo/html.js');
  const template = '<html lang="ar" dir="rtl"><head><meta name="viewport" content="x" /><meta name="home-photo" content="/assets/a.webp" /><script type="module" src="/m.js"></script></head><body><div id="root"></div></body></html>';
  const at = (canonical, extra) => renderHtml(template, { lang: 'ar', title: 't', description: 'd', canonical }, extra);
  for (const home of ['https://x.com/', 'https://x.com', 'https://x.com/en']) assert.match(at(home), /rel="preload" as="image" href="\/assets\/a.webp"[^>]*>.*m\.js/);
  assert.doesNotMatch(at('https://x.com/shop'), /rel="preload"/);
  const product = at('https://x.com/products/a', { product: { images: ['https://res.cloudinary.com/x/image/upload/v1/a.png'] } });
  assert.match(product, /imagesrcset=.*m\.js/s);
});

test('the shop page carries its banners and asks for the first one', async () => {
  const { renderHtml } = await import('../src/services/seo/html.js');
  const template = '<html lang="ar" dir="rtl"><head><meta name="viewport" content="x" /></head><body><div id="root"></div></body></html>';
  const banners = [{ id: '1', image: 'https://res.cloudinary.com/x/image/upload/v1/b.png', linkType: 'none' }];
  const html = renderHtml(template, { lang: 'ar', title: 't', description: 'd', canonical: 'https://x.com/shop' }, { banners });
  assert.match(html, /imagesrcset="[^"]*w_480\/v1\/b\.png 480w[^"]*w_1400\/v1\/b\.png 1400w"/);
  assert.match(html, /id="page-banners">\[\{"id":"1"/);
});

test('the listing carries its first products and asks for the first two photos', async () => {
  const { renderHtml } = await import('../src/services/seo/html.js');
  const template = '<html lang="ar" dir="rtl"><head><meta name="viewport" content="x" /></head><body><div id="root"></div></body></html>';
  const card = (n) => ({ _id: n, images: [`https://res.cloudinary.com/x/image/upload/v1/${n}.png`] });
  const products = { query: '?page=1&limit=12&sort=-createdAt', data: ['a', 'b', 'c'].map(card), pagination: {} };
  const html = renderHtml(template, { lang: 'ar', title: 't', description: 'd', canonical: 'https://x.com/categories' }, { products });
  assert.deepEqual([...html.matchAll(/rel="preload"[^>]*w_800\/v1\/(\w)\.png"/g)].map((m) => m[1]), ['a', 'b']);
  assert.match(html, /id="page-products">\{"query":"\?page=1&limit=12&sort=-createdAt"/);
});
