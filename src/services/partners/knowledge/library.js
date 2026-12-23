// src/services/partners/knowledge/library.js
//
// Reads the knowledge center for one kind of reader. A partner only ever gets what is marked «partners» and
// belongs to a product still on sale; the team also gets «team». Hidden things show only on the management pages.
import HowGuide from '../../../models/HowGuide.js';
import KnowledgeEntry from '../../../models/KnowledgeEntry.js';
import KnowledgeMedia from '../../../models/KnowledgeMedia.js';
import Product from '../../../models/Product.js';
import MediaFile from '../../../models/MediaFile.js';
import ProductGuide from '../../../models/ProductGuide.js';
import { getLivePriceAfterDiscount } from '../../../utils/productOffer.js';
import { CONCERN_LABELS } from '../../../utils/searchIndex.js';
import { watchLink } from '../../mediaLibrary.js';
import { getPartnerSettings } from '../program.js';
import { filler } from './fill.js';
import { rankDocs, toDoc } from './search.js';

const CACHE_MS = 30_000;
const caches = new Map(); // reader → { at, library }

/** Which `visibility` values each reader sees. */
export const visibleTo = (reader) => (reader === 'team' ? ['partners', 'team'] : ['partners']);

/** Call after any change by the team. */
export const forgetLibrary = () => caches.clear();

const ORDER = { order: 1, createdAt: 1, _id: 1 };
const PRODUCT_FIELDS = 'name nameEn nameAr slug images price priceAfterDiscount offerEndsAt concerns composition compositionAr advantages advantagesAr';

/** A product as the knowledge center names it: the guide's short name first. */
const productRef = (p, guide) => ({
  _id: p._id,
  slug: p.slug,
  nameEn: guide?.nameEn || p.nameEn || p.name || '',
  nameAr: guide?.nameAr || p.nameAr || '',
  image: p.images?.[0] ?? null,
  /** Has a guide this reader can open. */
  open: Boolean(guide),
});

export const productCard = (p, guide) => ({
  ...productRef(p, guide),
  price: p.price,
  salePrice: getLivePriceAfterDiscount(p),
});

/** Media rows with what plays a video: signed addresses, since a <video> cannot send the login. A row whose file is gone is left out. */
export const withVideos = async (rows) => {
  const ids = rows.map((row) => row.file).filter(Boolean);
  const files = ids.length ? await MediaFile.find({ _id: { $in: ids } }).select('poster durationSec hevc').lean() : [];
  const fileOf = new Map(files.map((file) => [String(file._id), file]));
  return rows.flatMap((row) => {
    if (!row.file) return [row];
    const file = fileOf.get(String(row.file));
    if (!file) return [];
    return [{ ...row, video: { url: watchLink(file._id), poster: file.poster ? watchLink(file._id, 'poster') : null, duration: file.durationSec, hevc: Boolean(file.hevc) } }];
  });
};

const plain = ({ seedKey, archivedAt, createdBy, updatedBy, __v, ...rest }) => rest;

/** Pure: keeps what a reader may see. Exported for the tests. */
export const filterFor = (reader, { products, guides, entries, media }) => {
  const allowed = visibleTo(reader);
  const see = (x) => !x.archivedAt && allowed.includes(x.visibility ?? 'partners');
  const onSale = new Set(products.map((p) => String(p._id)));
  const ok = (x) => see(x) && (!x.product || onSale.has(String(x.product)));
  return { products, guides: guides.filter(ok), entries: entries.filter(ok), media: media.filter(ok) };
};

const build = async (reader) => {
  const where = { archivedAt: null, visibility: { $in: visibleTo(reader) } };
  const [products, guides, entries, media, hows, settings] = await Promise.all([
    Product.find({ isActive: true }).select(PRODUCT_FIELDS).sort({ createdAt: 1 }).lean(),
    ProductGuide.find(where).lean(),
    KnowledgeEntry.find(where).sort(ORDER).lean(),
    KnowledgeMedia.find(where).sort(ORDER).lean(),
    HowGuide.find(where).sort(ORDER).lean(),
    getPartnerSettings(),
  ]);
  const fill = filler(settings);
  const seen = filterFor(reader, { products, guides, entries, media: await withVideos(media) });
  const guideOf = new Map(seen.guides.map((g) => [String(g.product), plain(g)]));
  const productOf = new Map(products.map((p) => [String(p._id), p]));
  const withProduct = (x) => {
    const p = x.product ? productOf.get(String(x.product)) : null;
    return { ...plain(x), product: p ? productRef(p, guideOf.get(String(p._id))) : null };
  };
  // A product without a guide the reader may see is not in the guide list.
  const cards = products
    .filter((p) => guideOf.has(String(p._id)))
    .map((p) => ({ raw: p, guide: guideOf.get(String(p._id)) }))
    .sort((a, b) => a.guide.order - b.guide.order)
    .map(({ raw, guide }) => ({ raw, guide, card: { ...productCard(raw, guide), taglineAr: guide.taglineAr, taglineEn: guide.taglineEn } }));
  const library = { cards, entries: seen.entries.map((e) => withProduct({ ...e, ...fill({ bodyAr: e.bodyAr, bodyEn: e.bodyEn }) })), media: seen.media.map(withProduct) };
  library.how = hows.map(plain).map((g) => ({
    ...g,
    ...fill({ introAr: g.introAr, introEn: g.introEn, steps: g.steps, exampleAr: g.exampleAr, exampleEn: g.exampleEn, mistakes: g.mistakes }),
    questions: library.entries.filter((e) => e.kind === 'faq' && e.topic === g.topic),
  }));
  const names = (p) => (p ? [p.nameEn, p.nameAr] : []);
  library.docs = [
    ...library.how.map(({ questions, ...g }) =>
      toDoc({ topic: g.topic, titleAr: g.titleAr, titleEn: g.titleEn, introAr: g.introAr, introEn: g.introEn, visibility: g.visibility }, 'how', [
        [[g.titleAr, g.titleEn, ...g.keywords], 1],
        [g.steps.flatMap((s) => [s.titleAr, s.titleEn]), 0.8],
        [[g.introAr, g.introEn, ...g.steps.flatMap((s) => [s.textAr, s.textEn])], 0.4],
      ])
    ),
    ...cards.map(({ raw, guide, card }) =>
      toDoc(card, 'product', [
        [[raw.nameEn, raw.name, raw.nameAr, card.nameAr, card.nameEn, ...guide.keywords], 1],
        [[guide.taglineAr, guide.taglineEn, ...(raw.concerns ?? []).flatMap((c) => CONCERN_LABELS[c] ?? [c]), ...guide.ingredients.flatMap((i) => [i.nameAr, i.nameEn])], 0.7],
        [[guide.summaryAr, guide.summaryEn, ...guide.forWho.flatMap((l) => [l.ar, l.en])], 0.4],
      ])
    ),
    ...library.entries.map((e) =>
      toDoc(e, e.kind, [
        [[e.titleAr, e.titleEn, ...e.keywords], 1],
        [names(e.product), 0.75],
        [[e.bodyAr, e.bodyEn], 0.4],
      ])
    ),
    ...library.media.map((m) => toDoc(m, 'media', [[[m.titleAr, m.titleEn, ...m.keywords, m.file ? 'فيديو video' : 'صورة photo'], 1], [names(m.product), 0.9]])),
  ];
  return library;
};

/** Everything a reader sees, read again at most every 30 seconds. */
export const getLibrary = async (reader) => {
  const kept = caches.get(reader);
  if (kept && Date.now() - kept.at < CACHE_MS) return kept.library;
  const library = build(reader);
  caches.set(reader, { at: Date.now(), library });
  library.catch(() => caches.delete(reader));
  return library;
};

/** Pure: one from each product in turn, the chosen ones first, so the first page is not all about one product. */
export const spread = (list, count) => {
  const groups = new Map();
  for (const entry of [...list.filter((e) => e.featured), ...list.filter((e) => !e.featured)]) {
    const key = String(entry.product?._id ?? '');
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const out = [];
  for (let i = 0; out.length < Math.min(count, list.length); i += 1) for (const group of groups.values()) if (group[i] && out.length < count) out.push(group[i]);
  return out;
};

const isProduct = (slug) => (x) => x.product?.slug === slug;

export const overview = async (reader) => {
  const { cards, entries, media, how } = await getLibrary(reader);
  const faqs = entries.filter((e) => e.kind === 'faq');
  const templates = entries.filter((e) => e.kind === 'template');
  return {
    products: cards.map((c) => c.card),
    how: how.map(({ topic, titleAr, titleEn, introAr, introEn, steps, visibility }) => ({ topic, titleAr, titleEn, introAr, introEn, steps: steps.length, visibility })),
    faqs: spread(faqs, 6),
    templates: spread(templates, 4),
    media: media.slice(0, 8),
    counts: { products: cards.length, faqs: faqs.length, templates: templates.length, media: media.length },
  };
};

/** One product's page, or null. */
export const productPage = async (reader, slug) => {
  const { cards, entries, media } = await getLibrary(reader);
  const found = cards.find((c) => c.raw.slug === slug);
  if (!found) return null;
  const { raw, guide, card } = found;
  return {
    product: { ...card, compositionEn: raw.composition ?? '', compositionAr: raw.compositionAr ?? '', advantagesEn: raw.advantages ?? '', advantagesAr: raw.advantagesAr ?? '' },
    guide,
    faqs: entries.filter((e) => e.kind === 'faq' && isProduct(slug)(e)),
    templates: entries.filter((e) => e.kind === 'template' && isProduct(slug)(e)),
    media: media.filter(isProduct(slug)),
  };
};

export const listEntries = async (reader, kind) => (await getLibrary(reader)).entries.filter((e) => e.kind === kind);
/** Every «how it works» guide in full, with its questions. */
export const listHow = async (reader) => (await getLibrary(reader)).how;
/** The topics that have a guide partners can open. */
export const howTopics = async () => (await listHow('partner')).map((g) => g.topic);
export const listMedia = async (reader) => (await getLibrary(reader)).media;

const LIMITS = { how: 3, faq: 12, product: 5, media: 8, template: 6 };

/** Search results by kind. */
export const search = async (reader, query) => {
  const ranked = rankDocs((await getLibrary(reader)).docs, query);
  const of = (type) => ranked.filter((r) => r.type === type).slice(0, LIMITS[type]).map((r) => r.item);
  return { how: of('how'), faqs: of('faq'), products: of('product'), media: of('media'), templates: of('template') };
};
