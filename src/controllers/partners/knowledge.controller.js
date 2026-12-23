// src/controllers/partners/knowledge.controller.js — the knowledge center: reading it, and the team's editing.
import asyncHandler from 'express-async-handler';
import HowGuide from '../../models/HowGuide.js';
import KnowledgeEntry from '../../models/KnowledgeEntry.js';
import KnowledgeMedia from '../../models/KnowledgeMedia.js';
import Product from '../../models/Product.js';
import ProductGuide, { GUIDE_LISTS } from '../../models/ProductGuide.js';
import { forgetLibrary, listEntries, listHow, listMedia, overview, productCard, productPage, search, withVideos } from '../../services/partners/knowledge/library.js';
import { pick } from '../../services/partners/shared.js';
import { logAdminCreate, logAdminDelete, logAdminUpdate, stampAuditFields } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';

const notFound = () => new ApiError('Not found', 404, { code: 'NOT_FOUND' });

// ── Reading (the same answers for a partner and for the team) ──

/** Who is reading is decided by the route, never by the request. */
export const readAs = (reader) => (req, res, next) => {
  req.knowledgeReader = reader;
  next();
};

export const getOverview = asyncHandler(async (req, res) => sendResponse(res, { message: 'Knowledge', data: await overview(req.knowledgeReader) }));
export const getProductPage = asyncHandler(async (req, res) => {
  const data = await productPage(req.knowledgeReader, req.params.slug);
  if (!data) throw notFound();
  sendResponse(res, { message: 'Product', data });
});
export const getFaqs = asyncHandler(async (req, res) => sendResponse(res, { message: 'Questions', data: await listEntries(req.knowledgeReader, 'faq') }));
export const getTemplates = asyncHandler(async (req, res) => sendResponse(res, { message: 'Templates', data: await listEntries(req.knowledgeReader, 'template') }));
export const getHow = asyncHandler(async (req, res) => sendResponse(res, { message: 'How it works', data: await listHow(req.knowledgeReader) }));
export const getMedia = asyncHandler(async (req, res) => sendResponse(res, { message: 'Media', data: await listMedia(req.knowledgeReader) }));
export const getSearch = asyncHandler(async (req, res) => sendResponse(res, { message: 'Search', data: await search(req.knowledgeReader, req.query.q) }));

// ── Managing ──

const MODELS = { entries: KnowledgeEntry, media: KnowledgeMedia, guides: ProductGuide, how: HowGuide };
const ORDER = { order: 1, createdAt: 1, _id: 1 };
const LOG = { entries: { tab: 'knowledge', resourceType: 'knowledge entry' }, media: { tab: 'knowledge', resourceType: 'knowledge picture' }, guides: { tab: 'knowledge', resourceType: 'product guide' }, how: { tab: 'knowledge', resourceType: 'how it works guide' } };
const title = (doc) => doc.titleAr || doc.titleEn;

const assertProduct = async (id) => {
  if (id && !(await Product.exists({ _id: id }))) throw new ApiError('Choose a product from the list', 400, { code: 'NO_PRODUCT' });
};
/** A new one goes to the end of its list. */
const nextOrder = async (Model, filter = {}) => ((await Model.findOne({ ...filter, archivedAt: null }).sort({ order: -1 }).select('order').lean())?.order ?? 0) + 1;

/** @route GET /partners/knowledge/entries?kind=faq|template */
export const manageEntries = asyncHandler(async (req, res) => {
  const rows = await KnowledgeEntry.find({ kind: req.query.kind, archivedAt: null }).sort(ORDER).lean();
  sendResponse(res, { message: 'Entries', data: rows });
});

const ENTRY_FIELDS = ['section', 'topic', 'format', 'product', 'titleAr', 'titleEn', 'bodyAr', 'bodyEn', 'keywords', 'featured', 'visibility'];

export const createEntry = asyncHandler(async (req, res) => {
  const { kind } = req.body;
  await assertProduct(req.body.product);
  const entry = new KnowledgeEntry({ ...pick(req.body, ENTRY_FIELDS), kind, order: await nextOrder(KnowledgeEntry, { kind }) });
  stampAuditFields(entry, req, { isCreate: true });
  await entry.save();
  forgetLibrary();
  logAdminCreate(req, { ...LOG.entries, doc: entry, resourceLabel: title(entry) });
  sendResponse(res, { statusCode: 201, message: 'Saved', data: entry });
});

export const updateEntry = asyncHandler(async (req, res) => {
  const entry = await KnowledgeEntry.findOne({ _id: req.params.id, archivedAt: null });
  if (!entry) throw notFound();
  if (req.body.product) await assertProduct(req.body.product);
  entry.set(pick(req.body, ENTRY_FIELDS));
  stampAuditFields(entry, req);
  await entry.save();
  forgetLibrary();
  logAdminUpdate(req, { ...LOG.entries, doc: entry, resourceLabel: title(entry) });
  sendResponse(res, { message: 'Saved', data: entry });
});

/** Deleting keeps the record out of sight, so running the seed again does not bring it back. */
export const removeOne = (what) =>
  asyncHandler(async (req, res) => {
    const doc = await MODELS[what].findOneAndUpdate({ _id: req.params.id, archivedAt: null }, { $set: { archivedAt: new Date(), updatedBy: req.user._id } }).lean();
    if (!doc) throw notFound();
    forgetLibrary();
    logAdminDelete(req, { ...LOG[what], doc, labelKey: what === 'guides' ? 'nameAr' : 'titleAr' });
    sendResponse(res, { message: 'Deleted', data: null });
  });

/** Pure: the listed ids take, in their new order, the places they already had. Exported for the tests. */
export const newPlaces = (rows, ids) => {
  const placeOf = new Map(rows.map((r) => [String(r._id), r.order]));
  const known = ids.map(String).filter((id) => placeOf.has(id));
  const places = known.map((id) => placeOf.get(id)).sort((a, b) => a - b);
  // Equal places would keep the old order: push each one past the one before it.
  for (let i = 1; i < places.length; i += 1) if (places[i] <= places[i - 1]) places[i] = places[i - 1] + 0.001;
  return known.map((id, i) => ({ id, order: places[i] }));
};

/** @route POST /partners/knowledge/{entries|media|guides|how}/reorder { ids } */
export const reorder = (what) =>
  asyncHandler(async (req, res) => {
    const Model = MODELS[what];
    const rows = await Model.find({ _id: { $in: req.body.ids }, archivedAt: null }).select('order').lean();
    const places = newPlaces(rows, req.body.ids);
    if (places.length) await Model.bulkWrite(places.map(({ id, order }) => ({ updateOne: { filter: { _id: id }, update: { $set: { order } } } })));
    forgetLibrary();
    sendResponse(res, { message: 'Saved', data: null });
  });

/** @route GET /partners/knowledge/guides — every product on sale, with its guide or null. */
export const manageGuides = asyncHandler(async (req, res) => {
  const [products, guides] = await Promise.all([
    Product.find({ isActive: true }).select('name nameEn nameAr slug images price priceAfterDiscount offerEndsAt').sort({ createdAt: 1 }).lean(),
    ProductGuide.find({ archivedAt: null }).lean(),
  ]);
  const guideOf = new Map(guides.map((g) => [String(g.product), g]));
  const rows = products.map((p) => {
    const guide = guideOf.get(String(p._id)) ?? null;
    return { product: productCard(p, guide), guide };
  });
  // In the order partners see them; what has no guide yet comes last.
  rows.sort((a, b) => (a.guide?.order ?? Infinity) - (b.guide?.order ?? Infinity) || 0);
  sendResponse(res, { message: 'Guides', data: rows });
});

const GUIDE_FIELDS = ['nameAr', 'nameEn', 'taglineAr', 'taglineEn', 'summaryAr', 'summaryEn', 'routineAr', 'routineEn', ...GUIDE_LISTS, 'ingredients', 'keywords', 'visibility'];

export const saveGuide = asyncHandler(async (req, res) => {
  const product = await Product.findById(req.params.id).select('name').lean();
  if (!product) throw notFound();
  const guide = (await ProductGuide.findOne({ product: product._id })) ?? new ProductGuide({ product: product._id, order: await nextOrder(ProductGuide) });
  const isCreate = guide.isNew;
  guide.set(pick(req.body, GUIDE_FIELDS));
  guide.archivedAt = null;
  stampAuditFields(guide, req, { isCreate });
  await guide.save();
  forgetLibrary();
  (isCreate ? logAdminCreate : logAdminUpdate)(req, { ...LOG.guides, doc: guide, resourceLabel: product.name });
  sendResponse(res, { message: 'Saved', data: guide });
});

export const manageMedia = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Media', data: await withVideos(await KnowledgeMedia.find({ archivedAt: null }).sort(ORDER).lean()) });
});

/** @route POST /partners/knowledge/media (multipart: images[], product, titleAr, titleEn, visibility) */
export const uploadMedia = asyncHandler(async (req, res) => {
  if (!req.files?.length) throw new ApiError('Choose at least one picture', 400, { code: 'NO_FILE' });
  await assertProduct(req.body.product);
  const from = await nextOrder(KnowledgeMedia);
  const many = req.files.length > 1;
  const name = (text, i) => (text ? `${text}${many ? ` ${i + 1}` : ''}` : '');
  const docs = await KnowledgeMedia.insertMany(
    req.files.map((file, i) => ({
      product: req.body.product || null,
      titleAr: name(req.body.titleAr, i),
      titleEn: name(req.body.titleEn, i),
      visibility: req.body.visibility,
      url: file.path,
      bytes: file.size ?? null,
      width: req.body.sizes?.[i]?.width ?? null,
      height: req.body.sizes?.[i]?.height ?? null,
      order: from + i,
      createdBy: req.user._id,
      updatedBy: req.user._id,
    }))
  );
  forgetLibrary();
  for (const doc of docs) logAdminCreate(req, { ...LOG.media, doc, resourceLabel: title(doc) });
  sendResponse(res, { statusCode: 201, message: 'Uploaded', data: docs });
});

const MEDIA_FIELDS = ['product', 'titleAr', 'titleEn', 'keywords', 'visibility'];
export const updateMedia = asyncHandler(async (req, res) => {
  const doc = await KnowledgeMedia.findOne({ _id: req.params.id, archivedAt: null });
  if (!doc) throw notFound();
  if (req.body.product) await assertProduct(req.body.product);
  doc.set(pick(req.body, MEDIA_FIELDS));
  stampAuditFields(doc, req);
  await doc.save();
  forgetLibrary();
  logAdminUpdate(req, { ...LOG.media, doc, resourceLabel: title(doc) });
  sendResponse(res, { message: 'Saved', data: doc });
});

// ── «How it works» guides: a fixed set of topics, so they are edited, hidden and moved, never added or deleted ──

export const manageHow = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'How it works', data: await HowGuide.find({ archivedAt: null }).sort(ORDER).lean() });
});

const HOW_FIELDS = ['titleAr', 'titleEn', 'introAr', 'introEn', 'steps', 'exampleAr', 'exampleEn', 'mistakes', 'keywords', 'visibility'];
export const saveHow = asyncHandler(async (req, res) => {
  const guide = await HowGuide.findOne({ _id: req.params.id, archivedAt: null });
  if (!guide) throw notFound();
  guide.set(pick(req.body, HOW_FIELDS));
  stampAuditFields(guide, req);
  await guide.save();
  forgetLibrary();
  logAdminUpdate(req, { ...LOG.how, doc: guide, resourceLabel: title(guide) });
  sendResponse(res, { message: 'Saved', data: guide });
});

/** @route POST /partners/knowledge/how/picture (multipart: image) — the address of a step's picture, saved with the guide. */
export const uploadHowPicture = asyncHandler(async (req, res) => {
  if (!req.file) throw new ApiError('Choose a picture', 400, { code: 'NO_FILE' });
  sendResponse(res, { statusCode: 201, message: 'Uploaded', data: { url: req.file.path } });
});
