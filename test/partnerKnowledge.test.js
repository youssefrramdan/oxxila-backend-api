// The knowledge center: searching by a piece of a question, who sees what, and the seed. Pure rules, no database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newPlaces } from '../src/controllers/partners/knowledge.controller.js';
import { brandMedia, generalEntries, howContent, knowledgeProducts } from '../src/data/knowledge/index.js';
import { HOW_TOPICS, topicsFor } from '../src/constants/howTopics.js';
import HowGuide from '../src/models/HowGuide.js';
import KnowledgeEntry from '../src/models/KnowledgeEntry.js';
import ProductGuide from '../src/models/ProductGuide.js';
import { normalizePermissions } from '../src/constants/adminTabs.js';
import { filler } from '../src/services/partners/knowledge/fill.js';
import { filterFor, spread } from '../src/services/partners/knowledge/library.js';
import { rankDocs, toDoc } from '../src/services/partners/knowledge/search.js';
import { planSeed } from '../src/services/partners/knowledge/seed.js';

const NAMES = {
  'oxxila-ultimate-bright-cream-gel-sunscreen-50gm': 'Sunscreen',
  'oxxila-ultimate-bright-cleanser-200ml': 'Cleanser',
  'oxxila-niacinamide-serum-10percent': 'Niacinamide Serum',
  'oxxila-acne-prone-skin-care-cream-50-ml': 'Acne-Prone Skin Care Cream',
  'oxxila-ultimate-bright-light-hydrating-and-pore-refining-cream-50ml': 'Hydrating & Pore-Refining Cream',
};
const all = [...knowledgeProducts.flatMap((p) => p.entries.map((e) => ({ ...e, name: NAMES[p.slug] }))), ...generalEntries];
const docs = all.filter((e) => e.kind === 'faq').map((e) => toDoc(e, 'faq', [[[e.titleAr, e.titleEn, ...e.keywords], 1], [[e.name], 0.75], [[e.bodyAr, e.bodyEn], 0.4]]));
const top = (query, n = 3) => rankDocs(docs, query).slice(0, n).map((r) => r.item.key);
const finds = (query, key, n) => assert.ok(top(query, n).includes(key), `«${query}» → ${top(query, n).join(', ')} (wanted ${key})`);

test('a piece of a question is enough', () => {
  finds('أجدد واقي الشمس', 'sun-reapply');
  finds('الفلوس بترجع', 'gen-refund');
  finds('كام مرة أستخدم الغسول في اليوم', 'cln-times');
  finds('ارجع المنتج', 'gen-return');
  finds('اسحب فلوسي', 'gen-withdraw');
  finds('withdraw money', 'gen-withdraw');
});

test('other words for the same thing', () => {
  finds('صن بلوك مكياج', 'sun-makeup');
  finds('كريم الحبوب للحامل', 'acn-pregnant');
  finds('سيروم مع vitamin c', 'ser-vitc');
  finds('التوصيل بياخد كام يوم', 'gen-ship-time');
});

test('spelling slips', () => {
  finds('سيرووم مع فيتامين سي', 'ser-vitc');
  finds('العموله بتتحسب ازاى', 'gen-commission');
  finds('استرجااع المنتج', 'gen-return');
  finds('comission', 'gen-commission', 4);
});

test('nothing related, or only small words, finds nothing', () => {
  assert.deepEqual(top('قطر اسكندرية'), []);
  assert.deepEqual(top('هل ينفع'), []);
  assert.deepEqual(top('؟!'), []);
});

test('a partner never gets team-only, hidden or deleted things, nor those of a product off sale', () => {
  const items = [
    { _id: 1, visibility: 'partners', product: 'a' },
    { _id: 2, visibility: 'team', product: 'a' },
    { _id: 3, visibility: 'hidden', product: 'a' },
    { _id: 4, visibility: 'partners', product: 'a', archivedAt: new Date() },
    { _id: 5, visibility: 'partners', product: 'off' },
    { _id: 6, visibility: 'partners', product: null },
  ];
  const data = { products: [{ _id: 'a' }], guides: items, entries: items, media: items };
  const seen = (reader, key) => filterFor(reader, data)[key].map((x) => x._id);
  for (const key of ['guides', 'entries', 'media']) {
    assert.deepEqual(seen('partner', key), [1, 6]);
    assert.deepEqual(seen('team', key), [1, 2, 6]);
  }
});

test('the first page takes from each product in turn', () => {
  const e = (id, product, featured) => ({ id, product: product && { _id: product }, featured });
  const list = [e(1, 'a', true), e(2, 'a', true), e(3, 'b', false), e(4, null, true), e(5, 'b', true)];
  assert.deepEqual(spread(list, 4).map((x) => x.id), [1, 4, 5, 2]);
  assert.deepEqual(spread(list, 9).length, 5);
});

const catalog = knowledgeProducts.map((p, i) => ({ _id: `${i}`.padStart(24, 'a'), slug: p.slug, images: ['https://x/upload/1.jpg'] }));
const content = { products: knowledgeProducts, general: generalEntries, media: brandMedia, how: howContent };

test('seeding twice adds nothing the second time, whatever the team did to the records', () => {
  const first = planSeed(content, { products: catalog, seedKeys: new Set(), guided: new Set() });
  assert.equal(first.guides.length, 5);
  assert.equal(first.media.length, 5 + brandMedia.length);
  assert.equal(first.entries.length, all.length);
  assert.equal(first.how.length, HOW_TOPICS.length);
  const seedKeys = new Set([...first.guides, ...first.entries, ...first.media, ...first.how].map((d) => d.seedKey));
  assert.equal(seedKeys.size, 10 + brandMedia.length + all.length + HOW_TOPICS.length); // every key is unique
  const again = planSeed(content, { products: catalog, seedKeys, guided: new Set() });
  assert.equal(again.guides.length + again.entries.length + again.media.length + again.how.length + again.topics.length, 0);
});

test('a missing product is reported, and a guide the team wrote is left alone', () => {
  const plan = planSeed(content, { products: catalog.slice(1), seedKeys: new Set(), guided: new Set([catalog[1]._id]) });
  assert.deepEqual(plan.missingProducts, [catalog[0].slug]);
  assert.equal(plan.guides.length, 3);
});

test('a product is found by its other slug, with the same keys', () => {
  const [renamed] = knowledgeProducts.filter((p) => p.otherSlugs);
  const products = catalog.map((p) => (p.slug === renamed.slug ? { ...p, slug: renamed.otherSlugs[0] } : p));
  const plan = planSeed(content, { products, seedKeys: new Set(), guided: new Set() });
  assert.deepEqual(plan.missingProducts, []);
  assert.ok(plan.guides.some((g) => g.seedKey === `guide:${renamed.slug}`));
});

test('the content fits the models, has both languages, and keeps the writing rules', async () => {
  const plan = planSeed(content, { products: catalog, seedKeys: new Set(), guided: new Set() });
  for (const doc of plan.entries) await new KnowledgeEntry(doc).validate();
  for (const doc of plan.guides) await new ProductGuide(doc).validate();
  for (const e of all) {
    assert.ok(e.titleEn && e.bodyEn, e.key);
    if (e.kind !== 'template') continue;
    assert.equal(e.bodyAr.includes('{الكود}'), e.bodyEn.includes('{code}'), e.key);
    // Whoever shares the code says there is a commission (programme terms).
    if (e.bodyAr.includes('{الكود}')) assert.ok(e.bodyAr.includes('عمولة') && e.bodyEn.includes('commission'), e.key);
  }
});

test('reordering a part of the list keeps it in the places it had', () => {
  const rows = [{ _id: 'a', order: 2 }, { _id: 'b', order: 5 }, { _id: 'c', order: 5 }];
  const places = newPlaces(rows, ['c', 'a', 'b', 'gone']);
  assert.deepEqual(places.map((p) => p.id), ['c', 'a', 'b']);
  assert.ok(places[0].order === 2 && places[1].order === 5 && places[2].order > 5);
});

test('the new permission follows «partners», and through it «loyalty»', () => {
  const crud = { create: true, read: true, update: true, delete: false };
  assert.equal(normalizePermissions({ partners: crud }).knowledge.read, true);
  assert.equal(normalizePermissions({ loyalty: crud }).knowledge.update, true);
  assert.equal(normalizePermissions({ partners: crud, knowledge: { read: false } }).knowledge.read, false);
  assert.equal(normalizePermissions({}).knowledge.read, false);
});

test('the guides cover every topic once, in both languages, and fit the model', async () => {
  assert.deepEqual(howContent.map((g) => g.topic), HOW_TOPICS);
  const plan = planSeed(content, { products: catalog, seedKeys: new Set(), guided: new Set() });
  for (const g of plan.how) {
    await new HowGuide(g).validate();
    assert.ok(g.titleEn && g.introAr && g.introEn && Boolean(g.exampleAr) === Boolean(g.exampleEn), g.topic);
    assert.equal(new Set(g.steps.map((s) => s.key)).size, g.steps.length, g.topic);
    for (const s of g.steps) assert.ok(s.key && s.titleAr && s.titleEn && s.textAr && s.textEn, `${g.topic}-${s.key}`);
    assert.ok(g.mistakes.every((m) => m.ar && m.en), g.topic);
  }
});

test('numbers in the texts come from the settings; other braces stay', () => {
  const fill = filler({ partnerMinWithdrawal: 1500, partnerPayoutDays: 5, partnersHub: { content: { extendDays: 4, autoConfirmHours: 36 } } });
  assert.equal(fill('أقل سحب {أقل سحب} خلال {أيام التحويل}'), 'أقل سحب 1,500 خلال 5');
  assert.deepEqual(fill([{ ar: '{الكود}', en: '{min withdrawal} {code}' }]), [{ ar: '{الكود}', en: '1,500 {code}' }]);
  // Every number written in the first content is one we know.
  const texts = JSON.stringify([howContent, generalEntries]);
  const left = [...fill(texts).matchAll(/\{([\u0600-\u06FF][^{}":]*|[a-z ]+)\}/g)].map((m) => m[1]);
  assert.deepEqual(left.filter((w) => !['الكود', 'code'].includes(w)), []);
});

test('questions saved before the guides get their topic, and only those', () => {
  const plan = planSeed(content, { products: catalog, seedKeys: new Set(['entry:gen-withdraw', 'entry:gen-levels']), guided: new Set(), untopiced: new Set(['entry:gen-withdraw', 'entry:gen-refund']) });
  assert.deepEqual(plan.topics, [{ seedKey: 'entry:gen-withdraw', topic: 'money' }]);
});

test('a partner sees the guides of the sections open for them', () => {
  assert.deepEqual(topicsFor(HOW_TOPICS, {}, {}), ['start', 'commission', 'money']);
  assert.deepEqual(topicsFor(HOW_TOPICS, { levels: true }, { deliveries: 1 }), ['start', 'commission', 'deliveries', 'money', 'levels']);
  assert.deepEqual(topicsFor(HOW_TOPICS, { pr: true, challenges: true, deliveries: true, levels: true }, null), HOW_TOPICS);
  assert.deepEqual(topicsFor(['money'], { pr: true }, null), ['money']);
});
