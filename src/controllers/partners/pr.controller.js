// src/controllers/partners/pr.controller.js
//
// Phase 4, the team's PR side: batches and their requests, PR stock («خصص قطع»), who got what, gifts.
// Money fields are only for admins who can read `partnerPayouts` (none here: PR is free product).
import asyncHandler from 'express-async-handler';
import CampaignEntry from '../../models/CampaignEntry.js';
import ChallengeAward from '../../models/ChallengeAward.js';
import Order from '../../models/Order.js';
import PartnerGift from '../../models/PartnerGift.js';
import PrBatch from '../../models/PrBatch.js';
import PrRequest from '../../models/PrRequest.js';
import PrStock from '../../models/PrStock.js';
import Product from '../../models/Product.js';
import User from '../../models/User.js';
import { batchCard, loadProducts, mayApply, moveNextRequests, notifyBatchOpened, orderBriefs, partnerRefs, productRef, sendBatchResults, stockNumbers, tell, batchParams } from '../../services/partners/campaigns/index.js';
import { sortedTiers, tierIndex } from '../../services/partners/levels.js';
import { getPartnerSettings, isPartner } from '../../services/partners/program.js';
import { pick, same } from '../../services/partners/shared.js';
import { recordAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';
import { assertPrStock, createPrOrder, prLabels } from '../../utils/prOrders.js';

const BATCH_FIELDS = ['titleAr', 'titleEn', 'descAr', 'descEn', 'ideasAr', 'ideasEn', 'coverImage', 'products', 'content', 'closesAt', 'resultAt', 'shipAt'];
const log = (req, action, type, id, label, summary) => recordAdminActivity(req, { tab: 'partners', action, resourceType: type, resourceId: id, resourceLabel: label, summary });
const clamp = (text, n) => String(text || '').slice(0, n);

const findBatch = async (id) => {
  const b = await PrBatch.findById(id);
  if (!b) throw new ApiError('Batch not found', 404, { code: 'NOT_FOUND' });
  return b;
};
const badState = (b, action) => new ApiError(`A ${b.status} batch cannot ${action}`, 409, { code: 'BAD_STATE', details: { status: b.status } });

// ── Batch shapes ──

const requestCounts = async (batchIds) => {
  const rows = await PrRequest.aggregate([
    { $match: { batch: { $in: batchIds } } },
    { $group: { _id: { b: '$batch', s: '$status', d: '$decision' }, n: { $sum: 1 }, received: { $sum: { $cond: [{ $ne: ['$receivedAt', null] }, 1, 0] } } } },
  ]);
  const out = new Map(batchIds.map((id) => [String(id), { requests: 0, accepted: 0, next: 0, declined: 0, undecided: 0, received: 0 }]));
  for (const r of rows) {
    const c = out.get(String(r._id.b));
    const { s, d } = r._id;
    c.received += r.received;
    if (!['applied', 'accepted', 'next', 'declined', 'done'].includes(s)) continue;
    c.requests += r.n;
    if (s === 'accepted' || s === 'done' || (s === 'applied' && d === 'accepted')) c.accepted += r.n;
    else if (s === 'next' || (s === 'applied' && d === 'next')) c.next += r.n;
    else if (s === 'declined' || (s === 'applied' && d === 'declined')) c.declined += r.n;
    else c.undecided += r.n;
  }
  return out;
};

const listItem = (b, counts) => ({
  _id: b._id,
  number: b.number,
  titleAr: b.titleAr,
  titleEn: b.titleEn,
  status: b.status,
  units: b.products.reduce((n, l) => n + l.units, 0),
  counts,
  closesAt: b.closesAt ?? null,
  resultAt: b.resultAt ?? null,
  shipAt: b.shipAt ?? null,
  sentAt: b.sentAt ?? null,
});

const fullBatch = async (b) => {
  const plain = b.toObject ? b.toObject() : b;
  const products = await loadProducts(plain.products.map((l) => l.product));
  const left = await stockNumbers({ products: [...products.keys()] });
  const counts = (await requestCounts([plain._id])).get(String(plain._id));
  const demand = await PrRequest.aggregate([
    { $match: { batch: plain._id, status: { $in: ['applied', 'accepted', 'next', 'declined', 'done'] } } },
    { $group: { _id: '$product', requested: { $sum: 1 }, accepted: { $sum: { $cond: [{ $or: [{ $in: ['$status', ['accepted', 'done']] }, { $and: [{ $eq: ['$status', 'applied'] }, { $eq: ['$decision', 'accepted'] }] }] }, 1, 0] } } } },
  ]);
  const latestRows = await PrRequest.find({ batch: plain._id, status: 'applied' }).sort({ createdAt: -1 }).limit(5).populate('partner', 'name').lean();
  const latestProducts = await loadProducts(latestRows.map((r) => r.product));
  const taken = counts.accepted;
  return {
    ...listItem(plain, counts),
    descAr: plain.descAr,
    descEn: plain.descEn,
    ideasAr: plain.ideasAr,
    ideasEn: plain.ideasEn,
    coverImage: plain.coverImage ?? null,
    content: plain.content,
    openedAt: plain.openedAt ?? null,
    closedAt: plain.closedAt ?? null,
    doneAt: plain.doneAt ?? null,
    createdAt: plain.createdAt,
    products: plain.products.map((l) => {
      const d = demand.find((x) => same(x._id, l.product));
      return { product: productRef(products.get(String(l.product)), left), units: l.units, requested: d?.requested ?? 0, accepted: d?.accepted ?? 0 };
    }),
    latest: latestRows.map((r) => ({ _id: r._id, partner: { _id: r.partner?._id, name: r.partner?.name }, product: { nameAr: latestProducts.get(String(r.product))?.nameAr ?? '', nameEn: latestProducts.get(String(r.product))?.nameEn ?? '' }, hook: r.idea?.hook ?? '', createdAt: r.createdAt })),
    preview: batchCard(plain, { lang: 'ar', taken }),
  };
};

/** Units of a batch's products against stock (its own reservation left out); and not below what is already chosen. */
const checkUnits = async (b, products) => {
  await assertPrStock(products.map((l) => ({ product: l.product, qty: l.units })), { exclude: b._id ? { kind: 'batch', ref: b._id } : null });
  if (!b._id) return;
  for (const l of products) {
    const chosen = await PrRequest.countDocuments({ batch: b._id, product: l.product, $or: [{ status: { $in: ['accepted', 'done'] } }, { status: 'applied', decision: 'accepted' }] });
    if (l.units < chosen) throw new ApiError('Units are fewer than the partners already chosen', 409, { code: 'UNITS_BELOW_ACCEPTED', details: { product: l.product, chosen } });
  }
};

const cleanBody = (body) => {
  const patch = pick(body, BATCH_FIELDS);
  for (const k of ['titleAr', 'titleEn']) if (patch[k] !== undefined) patch[k] = clamp(patch[k], 80);
  for (const k of ['closesAt', 'resultAt', 'shipAt']) if (patch[k] === '') patch[k] = null;
  if (patch.products) {
    const seen = new Set();
    patch.products = patch.products.filter((l) => !seen.has(String(l.product)) && seen.add(String(l.product))).map((l) => ({ product: l.product, units: Number(l.units) || 0 }));
  }
  const dates = [patch.closesAt, patch.resultAt, patch.shipAt].filter(Boolean).map((d) => +new Date(d));
  if (dates.length > 1 && dates.some((d, i) => i && d < dates[i - 1])) throw new ApiError('Dates must go: closes, result, ship', 400, { code: 'BAD_DATES' });
  return patch;
};

// ── Batches ──

/** @route GET /api/v1/partners/pr/batches */
export const listBatches = asyncHandler(async (req, res) => {
  const rows = await PrBatch.find().sort({ number: -1 }).lean();
  const counts = await requestCounts(rows.map((b) => b._id));
  const products = await loadProducts(rows.flatMap((b) => b.products.map((l) => l.product)));
  const items = rows.map((b) => ({
    ...listItem(b, counts.get(String(b._id))),
    products: b.products.map((l) => { const p = productRef(products.get(String(l.product))); return p ? { _id: p._id, nameAr: p.nameAr, nameEn: p.nameEn, image: p.image, units: l.units } : null; }).filter(Boolean),
  }));
  sendResponse(res, { message: 'Batches', data: { open: items.find((b) => b.status === 'open') ?? null, rows: items } });
});

/** @route GET /api/v1/partners/pr/batches/:id */
export const getBatch = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Batch', data: await fullBatch(await findBatch(req.params.id)) });
});

const nextNumber = async () => ((await PrBatch.findOne().sort({ number: -1 }).select('number').lean())?.number ?? 0) + 1;

const doOpen = async (b) => {
  const other = await PrBatch.findOne({ status: 'open', _id: { $ne: b._id } }).select('number').lean();
  if (other) throw new ApiError('Another batch is already open', 409, { code: 'BATCH_ALREADY_OPEN', details: { _id: other._id, number: other.number } });
  if (!b.products.some((l) => l.units > 0)) throw new ApiError('Add at least one product with units', 400, { code: 'INCOMPLETE', details: ['products'] });
  if (!b.closesAt) throw new ApiError('Choose when applications close', 400, { code: 'INCOMPLETE', details: ['closesAt'] });
  await checkUnits(b, b.products);
  b.status = 'open';
  b.openedAt = b.openedAt ?? new Date();
  b.closedAt = null;
  await b.save();
  void notifyBatchOpened(b.toObject());
};

/** @route POST /api/v1/partners/pr/batches[?open=1] */
export const createBatch = asyncHandler(async (req, res) => {
  const patch = cleanBody(req.body);
  if (patch.products) await checkUnits({}, patch.products);
  let batch;
  for (let attempt = 0; attempt < 3 && !batch; attempt += 1) {
    try {
      batch = await PrBatch.create({ ...patch, number: await nextNumber(), createdBy: req.user._id });
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
  }
  if (!batch) throw new ApiError('Could not number the batch, try again', 409, { code: 'NUMBER_CLASH' });
  await moveNextRequests();
  if (req.query.open === '1' || req.query.open === 'true') {
    try {
      await doOpen(batch);
    } catch (error) {
      // "Save and open" that cannot open must not leave a stray draft behind.
      await batch.deleteOne();
      throw error;
    }
  }
  log(req, 'create', 'prBatch', batch._id, `Batch ${batch.number}`, `Created PR batch ${batch.number}`);
  sendResponse(res, { statusCode: 201, message: 'Batch created', data: await fullBatch(batch) });
});

/** @route PUT /api/v1/partners/pr/batches/:id */
export const updateBatch = asyncHandler(async (req, res) => {
  const b = await findBatch(req.params.id);
  if (!['draft', 'open', 'closed'].includes(b.status)) throw badState(b, 'be edited');
  const patch = cleanBody(req.body);
  if (patch.products) await checkUnits(b, patch.products);
  Object.assign(b, patch);
  await b.save();
  log(req, 'update', 'prBatch', b._id, `Batch ${b.number}`, `Updated PR batch ${b.number}`);
  sendResponse(res, { message: 'Batch saved', data: await fullBatch(b) });
});

/** @route DELETE /api/v1/partners/pr/batches/:id — drafts only. */
export const deleteBatch = asyncHandler(async (req, res) => {
  const b = await findBatch(req.params.id);
  if (b.status !== 'draft') throw badState(b, 'be deleted');
  await PrRequest.deleteMany({ batch: b._id });
  await b.deleteOne();
  log(req, 'delete', 'prBatch', b._id, `Batch ${b.number}`, `Deleted PR batch ${b.number}`);
  sendResponse(res, { message: 'Batch deleted' });
});

/** @route POST /api/v1/partners/pr/batches/:id/open */
export const openBatch = asyncHandler(async (req, res) => {
  const b = await findBatch(req.params.id);
  if (b.status !== 'draft') throw badState(b, 'open');
  await doOpen(b);
  await moveNextRequests();
  log(req, 'activate', 'prBatch', b._id, `Batch ${b.number}`, `Opened PR batch ${b.number}`);
  sendResponse(res, { message: 'Batch opened', data: await fullBatch(b) });
});

/** @route POST /api/v1/partners/pr/batches/:id/close */
export const closeBatch = asyncHandler(async (req, res) => {
  const b = await findBatch(req.params.id);
  if (b.status !== 'open') throw badState(b, 'close');
  b.status = 'closed';
  b.closedAt = new Date();
  await b.save();
  log(req, 'update', 'prBatch', b._id, `Batch ${b.number}`, `Closed PR batch ${b.number}`);
  sendResponse(res, { message: 'Applications closed', data: await fullBatch(b) });
});

/** @route POST /api/v1/partners/pr/batches/:id/reopen */
export const reopenBatch = asyncHandler(async (req, res) => {
  const b = await findBatch(req.params.id);
  if (b.status !== 'closed') throw badState(b, 'reopen');
  if (b.closesAt && +new Date(b.closesAt) <= Date.now()) throw new ApiError('The closing date has passed: move it first', 409, { code: 'APPLY_DATE_PASSED' });
  await doOpen(b);
  log(req, 'update', 'prBatch', b._id, `Batch ${b.number}`, `Reopened PR batch ${b.number}`);
  sendResponse(res, { message: 'Applications open again', data: await fullBatch(b) });
});

/** @route POST /api/v1/partners/pr/batches/:id/finish */
export const finishBatch = asyncHandler(async (req, res) => {
  const b = await findBatch(req.params.id);
  if (b.status !== 'sent') throw badState(b, 'finish');
  b.status = 'done';
  b.doneAt = new Date();
  await b.save();
  log(req, 'update', 'prBatch', b._id, `Batch ${b.number}`, `Finished PR batch ${b.number}`);
  sendResponse(res, { message: 'Batch finished', data: await fullBatch(b) });
});

/** @route POST /api/v1/partners/pr/batches/:id/send-results { dryRun? } */
export const sendResults = asyncHandler(async (req, res) => {
  const b = await findBatch(req.params.id);
  if (!['open', 'closed'].includes(b.status)) throw badState(b, 'send results');
  const dryRun = Boolean(req.body?.dryRun);
  if (!dryRun && b.status === 'open') {
    b.status = 'closed';
    b.closedAt = new Date();
    await b.save();
  }
  const summary = await sendBatchResults(b.toObject(), { dryRun, by: req.user._id });
  if (!dryRun) log(req, 'update', 'prBatch', b._id, `Batch ${b.number}`, `Sent the results of PR batch ${b.number}`);
  sendResponse(res, { message: dryRun ? 'Preview' : 'Results sent', data: summary });
});

// ── Requests ──

const RATING_RANK = { strong: 0, good: 1, weak: 2 };

/** @route GET /api/v1/partners/pr/batches/:id/requests */
export const listRequests = asyncHandler(async (req, res) => {
  const b = await findBatch(req.params.id);
  const { status, decision } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const filter = { batch: b._id };
  if (status && status !== 'all') filter.status = status;
  if (decision === 'none') filter.decision = null;
  else if (decision) filter.decision = decision;
  const all = await PrRequest.find(filter).lean();
  const [refs, products, briefs, counts, moved, wins] = await Promise.all([
    partnerRefs(all.map((r) => r.partner)),
    loadProducts(all.map((r) => r.product)),
    orderBriefs(all.map((r) => r.order)),
    requestCounts([b._id]),
    PrBatch.find({ _id: { $in: all.map((r) => r.movedFrom).filter(Boolean) } }).select('number').lean(),
    ChallengeAward.aggregate([{ $match: { partner: { $in: all.map((r) => r.partner) }, status: 'confirmed' } }, { $group: { _id: '$partner', n: { $sum: 1 } } }]),
  ]);
  const left = await stockNumbers({ products: [...products.keys()] });
  const settings = await getPartnerSettings();
  const tiers = sortedTiers(settings);
  const rank = (r) => RATING_RANK[r.rating] ?? 3;
  const own = (r) => refs.get(String(r.partner))?.ownPosts ?? 0;
  // Best idea first, then whoever posts about us on their own, then the level, then who asked first.
  all.sort((a, c) => rank(a) - rank(c) || own(c) - own(a) || tierIndex(tiers, refs.get(String(c.partner))?.tier?.key) - tierIndex(tiers, refs.get(String(a.partner))?.tier?.key) || +new Date(a.createdAt) - +new Date(c.createdAt));
  const rows = all.slice((page - 1) * limit, page * limit).map((r) => ({
    _id: r._id,
    partner: refs.get(String(r.partner)),
    product: productRef(products.get(String(r.product)), left),
    format: r.format,
    idea: r.idea,
    rating: r.rating,
    note: r.note,
    decision: r.decision,
    reason: r.reason,
    status: r.status,
    source: r.source,
    movedFrom: r.movedFrom ? { _id: r.movedFrom, number: moved.find((m) => same(m._id, r.movedFrom))?.number ?? null } : null,
    challengeWins: wins.find((w) => same(w._id, r.partner))?.n ?? 0,
    createdAt: r.createdAt,
    order: r.order ? briefs.get(String(r.order)) ?? null : null,
    needsAddress: r.needsAddress,
    receivedAt: r.receivedAt,
  }));
  sendResponse(res, { message: 'Requests', data: { rows, counts: counts.get(String(b._id)) }, pagination: { page, limit, total: all.length, pages: Math.ceil(all.length / limit) } });
});

/** @route PUT /api/v1/partners/pr/requests/:id { rating?, note?, decision?, reason?, product? } */
export const updateRequest = asyncHandler(async (req, res) => {
  const r = await PrRequest.findById(req.params.id);
  if (!r) throw new ApiError('Request not found', 404, { code: 'NOT_FOUND' });
  const b = await PrBatch.findById(r.batch);
  const body = req.body;
  if ('rating' in body) r.rating = body.rating;
  if ('note' in body) r.note = clamp(body.note, 300);
  if ('decision' in body || 'product' in body || 'reason' in body) {
    if (r.status !== 'applied') throw new ApiError('Only requests waiting for an answer can be decided', 409, { code: 'NOT_PENDING', details: { status: r.status } });
    if ('product' in body) {
      if (!b.products.some((l) => same(l.product, body.product))) throw new ApiError('This product is not in the batch', 409, { code: 'PRODUCT_NOT_IN_BATCH' });
      r.product = body.product;
    }
    if ('decision' in body) {
      r.decision = body.decision;
      r.reason = body.decision === 'declined' ? clamp(body.reason, 300) : '';
    } else if ('reason' in body) r.reason = clamp(body.reason, 300);
    if (r.decision === 'accepted') {
      if (!r.product) throw new ApiError('Choose a product first', 409, { code: 'PRODUCT_REQUIRED' });
      const units = b.products.find((l) => same(l.product, r.product))?.units ?? 0;
      const taken = await PrRequest.countDocuments({ batch: b._id, product: r.product, _id: { $ne: r._id }, $or: [{ status: { $in: ['accepted', 'done', 'invited'] } }, { status: 'applied', decision: 'accepted' }] });
      if (taken + 1 > units) throw new ApiError('No units left for this product', 409, { code: 'UNITS_FULL', details: { product: r.product, units } });
    }
  }
  await r.save();
  sendResponse(res, { message: 'Saved', data: { _id: r._id, rating: r.rating, note: r.note, decision: r.decision, reason: r.reason, product: r.product, status: r.status } });
});

/** @route POST /api/v1/partners/pr/batches/:id/invite { partners, message, reservedUntil, products? } */
export const inviteToBatch = asyncHandler(async (req, res) => {
  const b = await findBatch(req.params.id);
  if (!['open', 'closed'].includes(b.status)) throw badState(b, 'invite');
  const { partners, message = '', reservedUntil } = req.body;
  if (+new Date(reservedUntil) <= Date.now()) throw new ApiError('Choose a date in the future', 400, { code: 'BAD_DATE' });
  const offered = (req.body.products?.length ? req.body.products : b.products.filter((l) => l.units > 0).map((l) => l.product)).map(String);
  if (offered.some((id) => !b.products.some((l) => same(l.product, id)))) throw new ApiError('A product is not in the batch', 409, { code: 'PRODUCT_NOT_IN_BATCH' });
  const settings = await getPartnerSettings();
  const users = await User.find({ _id: { $in: partners } }).select('name email partner').lean();
  const reinvitable = ['expired', 'invite_declined', 'withdrawn'];
  const invited = [];
  const skipped = [];
  for (const id of partners) {
    const u = users.find((x) => same(x._id, id));
    if (!u || (!isPartner(u) && u.partner?.status !== 'suspended')) skipped.push({ partner: id, reason: 'not_partner' });
    else if (!isPartner(u)) skipped.push({ partner: id, reason: 'stopped' });
    else if (!mayApply(u, settings, { tab: 'pr' })) skipped.push({ partner: id, reason: 'no_tab' });
    else {
      const existing = await PrRequest.findOne({ batch: b._id, partner: id });
      if (existing && !reinvitable.includes(existing.status)) {
        skipped.push({ partner: id, reason: 'already_in' });
        continue;
      }
      const data = { source: 'invited', status: 'invited', decision: null, reason: '', product: null, invite: { message: clamp(message, 300), reservedUntil, by: req.user._id, products: offered }, withdrawnAt: null };
      if (existing) Object.assign(existing, data, { order: null, needsAddress: false });
      await (existing ?? new PrRequest({ batch: b._id, partner: id, ...data })).save();
      invited.push(id);
      await tell(id, 'batchInvite', {
        params: { ...batchParams(b), message: clamp(message, 300), reservedUntil },
        mail: (l) => ({ title: l === 'en' ? b.titleEn : b.titleAr, message: clamp(message, 300), reservedUntil: new Date(reservedUntil) }),
      });
    }
  }
  log(req, 'update', 'prBatch', b._id, `Batch ${b.number}`, `Invited ${invited.length} partners to PR batch ${b.number}`);
  sendResponse(res, { message: 'Invitations sent', data: { invited: invited.length, skipped } });
});

// ── Stock ──

const stockRows = async (productIds = null) => {
  const rowsDb = await PrStock.find(productIds ? { product: { $in: productIds } } : {}).select('product').lean();
  const ids = productIds ?? rowsDb.map((r) => String(r.product));
  const numbers = await stockNumbers({ products: ids.length ? ids : null });
  const all = productIds ? ids : [...new Set([...ids, ...[...numbers.keys()]])];
  const products = await loadProducts(all);
  return all
    .filter((id) => numbers.has(String(id)) && products.has(String(id)))
    .map((id) => {
      const n = numbers.get(String(id));
      return { product: productRef(products.get(String(id)), numbers), allocated: n.allocated, sent: n.sent, reserved: n.reserved, left: n.left, usedBy: n.usedBy };
    });
};

/** @route GET /api/v1/partners/pr/stock */
export const getStock = asyncHandler(async (req, res) => {
  const rows = await stockRows();
  const totals = rows.reduce((t, r) => ({ allocated: t.allocated + r.allocated, sent: t.sent + r.sent, reserved: t.reserved + r.reserved, left: t.left + r.left }), { allocated: 0, sent: 0, reserved: 0, left: 0 });
  sendResponse(res, { message: 'PR stock', data: { totals, rows } });
});

/** @route GET /api/v1/partners/pr/stock/products?q= — store products to add. */
export const searchStockProducts = asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const filter = { isActive: true, ...(q ? { $or: ['nameAr', 'nameEn', 'name'].map((f) => ({ [f]: { $regex: escaped, $options: 'i' } })) } : {}) };
  const rows = await Product.find(filter).select('nameAr nameEn name images price stock').sort({ nameEn: 1 }).limit(30).lean();
  const numbers = await stockNumbers({ products: rows.map((p) => String(p._id)) });
  sendResponse(res, { message: 'Products', data: rows.map((p) => productRef(p, numbers)) });
});

/** @route POST /api/v1/partners/pr/stock/allocate { product, qty (±), note? } */
export const allocate = asyncHandler(async (req, res) => {
  const { product, qty, note = '' } = req.body;
  const p = await Product.findById(product).select('nameAr nameEn name stock');
  if (!p) throw new ApiError('Product not found', 404, { code: 'NOT_FOUND' });
  const entry = { qty, by: req.user._id, at: new Date(), note: clamp(note, 200) };
  if (qty > 0) {
    const took = await Product.updateOne({ _id: product, stock: { $gte: qty } }, { $inc: { stock: -qty } });
    if (took.modifiedCount !== 1) throw new ApiError('The store does not have that many', 409, { code: 'STORE_STOCK_SHORT', details: { product, name: p.nameAr || p.nameEn || p.name, need: qty, stock: p.stock } });
    try {
      await PrStock.updateOne({ product }, { $inc: { allocated: qty }, $push: { log: entry } }, { upsert: true });
    } catch (error) {
      await Product.updateOne({ _id: product }, { $inc: { stock: qty } });
      throw error;
    }
  } else {
    const n = -qty;
    const numbers = await stockNumbers({ products: [product] });
    const left = numbers.get(String(product))?.left ?? 0;
    if (left < n) throw new ApiError('Not enough PR stock left to take back', 409, { code: 'PR_STOCK_SHORT', details: [{ product, name: p.nameAr || p.nameEn || p.name, need: n, left: Math.max(0, left) }] });
    const took = await PrStock.updateOne({ product, allocated: { $gte: n } }, { $inc: { allocated: -n }, $push: { log: entry } });
    if (took.modifiedCount !== 1) throw new ApiError('Not enough PR stock left to take back', 409, { code: 'PR_STOCK_SHORT', details: [{ product, name: p.nameAr || p.nameEn || p.name, need: n, left: 0 }] });
    await Product.updateOne({ _id: product }, { $inc: { stock: n } });
  }
  log(req, 'update', 'prStock', product, p.nameEn || p.name, `${qty > 0 ? 'Allocated' : 'Took back'} ${Math.abs(qty)} of "${p.nameEn || p.name}" ${qty > 0 ? 'to' : 'from'} PR stock`);
  const [row] = await stockRows([String(product)]);
  sendResponse(res, { message: 'Saved', data: row });
});

// ── Who got what ──

const SOURCE_KINDS = { batch: 'batch', campaign: 'campaign', gift: 'gift' };

/** @route GET /api/v1/partners/pr/given?q=&source=&product=&page&limit */
export const getGiven = asyncHandler(async (req, res) => {
  const { q, source, product } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
  const orders = await Order.find({ pr: { $ne: null }, orderStatus: { $nin: ['cancelled', 'returned'] } }).select('items pr orderStatus createdAt').sort({ createdAt: -1 }).lean();
  const orderIds = orders.map((o) => o._id);
  const [entries, requests, gifts, waitEntries, waitRequests, waitGifts, labels, briefs] = await Promise.all([
    CampaignEntry.find({ order: { $in: orderIds } }).select('order receivedAt').lean(),
    PrRequest.find({ order: { $in: orderIds } }).select('order receivedAt').lean(),
    PartnerGift.find({ order: { $in: orderIds } }).select('order receivedAt').lean(),
    CampaignEntry.find({ status: 'accepted', order: null, needsAddress: true }).populate('campaign', 'titleAr reward').lean(),
    PrRequest.find({ status: 'accepted', order: null, needsAddress: true }).populate('batch', 'number titleAr').lean(),
    PartnerGift.find({ status: 'waiting_address' }).lean(),
    prLabels(orders),
    orderBriefs(orderIds),
  ]);
  const receivedOf = new Map([...entries, ...requests, ...gifts].map((d) => [String(d.order), d.receivedAt]));
  const rows = [];
  for (const o of orders) {
    const label = labels.get(String(o._id));
    for (const i of o.items) rows.push({ partnerId: o.pr.partner, productId: i.product, qty: i.quantity, source: { kind: o.pr.kind, ref: o.pr.ref, label: label?.label ?? '' }, order: briefs.get(String(o._id)) ?? null, needsAddress: false, receivedAt: receivedOf.get(String(o._id)) ?? null, at: o.createdAt });
  }
  for (const e of waitEntries) for (const b of e.campaign?.reward?.bundle ?? []) rows.push({ partnerId: e.partner, productId: b.product, qty: b.qty, source: { kind: 'campaign', ref: e.campaign._id, label: e.campaign.titleAr }, order: null, needsAddress: true, receivedAt: null, at: e.createdAt });
  for (const r of waitRequests) if (r.product) rows.push({ partnerId: r.partner, productId: r.product, qty: 1, source: { kind: 'batch', ref: r.batch._id, label: `قدّم بفكرة: ${r.batch.titleAr || r.batch.number}` }, order: null, needsAddress: true, receivedAt: null, at: r.createdAt });
  for (const g of waitGifts) for (const i of g.items) rows.push({ partnerId: g.partner, productId: i.product, qty: i.qty, source: { kind: 'gift', ref: g._id, label: 'هدية' }, order: null, needsAddress: true, receivedAt: null, at: g.createdAt });

  const [users, products] = await Promise.all([User.find({ _id: { $in: [...new Set(rows.map((r) => String(r.partnerId)))] } }).select('name').lean(), loadProducts(rows.map((r) => r.productId))]);
  const needle = String(q || '').trim().toLowerCase();
  let list = rows.filter((r) => (!source || SOURCE_KINDS[source] === r.source.kind) && (!product || same(product, r.productId)));
  if (needle) {
    list = list.filter((r) => {
      const name = users.find((u) => same(u._id, r.partnerId))?.name ?? '';
      const p = products.get(String(r.productId));
      return [name, p?.nameAr, p?.nameEn].some((t) => String(t || '').toLowerCase().includes(needle));
    });
  }
  list.sort((a, b) => +new Date(b.at) - +new Date(a.at));
  const left = await stockNumbers({ products: [...new Set(list.slice((page - 1) * limit, page * limit).map((r) => String(r.productId)))] });
  const out = list.slice((page - 1) * limit, page * limit).map((r) => ({
    partner: { _id: r.partnerId, name: users.find((u) => same(u._id, r.partnerId))?.name ?? '' },
    product: productRef(products.get(String(r.productId)), left),
    qty: r.qty,
    source: r.source,
    order: r.order,
    needsAddress: r.needsAddress,
    receivedAt: r.receivedAt,
    content: null,
  }));
  sendResponse(res, { message: 'Given', data: { rows: out, pagination: { page, limit, total: list.length, pages: Math.ceil(list.length / limit) } } });
});

// ── Gifts ──

const giftView = async (g) => {
  const plain = g.toObject ? g.toObject() : g;
  const [products, refs, briefs] = await Promise.all([loadProducts(plain.items.map((i) => i.product)), partnerRefs([plain.partner]), orderBriefs([plain.order])]);
  const left = await stockNumbers({ products: [...products.keys()] });
  return {
    _id: plain._id,
    partner: refs.get(String(plain.partner)) ?? null,
    items: plain.items.map((i) => ({ product: productRef(products.get(String(i.product)), left), qty: i.qty })),
    message: plain.message,
    status: plain.status,
    order: plain.order ? briefs.get(String(plain.order)) ?? null : null,
    receivedAt: plain.receivedAt ?? null,
    createdAt: plain.createdAt,
  };
};

/**
 * Send one gift (the same items) to each partner in `partnerIds`. All checks run before anything is created:
 * every partner must be active, every product must exist, and the PR stock must cover items × partners.
 * Returns the created gift documents.
 */
export const sendGifts = async ({ partnerIds, items, message = '', by = null }) => {
  const ids = [...new Set(partnerIds.map(String))];
  const users = await User.find({ _id: { $in: ids } }).select('name email partner').lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const bad = ids.filter((id) => !byId.has(id) || !isPartner(byId.get(id)));
  if (bad.length) throw new ApiError('This partner is not active', 409, { code: 'PARTNER_NOT_ACTIVE', details: { names: bad.map((id) => byId.get(id)?.name || id) } });
  const merged = new Map();
  for (const i of items) merged.set(String(i.product), (merged.get(String(i.product)) || 0) + Number(i.qty));
  const list = [...merged].map(([product, qty]) => ({ product, qty }));
  const found = await Product.countDocuments({ _id: { $in: list.map((i) => i.product) } });
  if (found !== list.length) throw new ApiError('A product was not found', 404, { code: 'NOT_FOUND' });
  await assertPrStock(list.map((i) => ({ product: i.product, qty: i.qty * ids.length })));
  const products = await loadProducts(list.map((i) => i.product));
  const gifts = [];
  for (const partner of ids) {
    const user = byId.get(partner);
    const gift = await PartnerGift.create({ partner, items: list, message: clamp(message, 300), createdBy: by });
    let hasAddress = Boolean(user.partner?.prAddress?.addressLine);
    if (hasAddress) {
      try {
        const order = await createPrOrder({ partnerId: partner, items: list, pr: { kind: 'gift', ref: gift._id }, by });
        gift.order = order._id;
        gift.status = 'ordered';
        await gift.save();
      } catch (error) {
        // The saved address does not work (zone gone): the partner confirms a new one.
        hasAddress = false;
      }
    }
    await tell(partner, 'giftSent', {
      params: { giftId: String(gift._id), items: list.map((i) => ({ nameAr: products.get(i.product)?.nameAr, nameEn: products.get(i.product)?.nameEn, qty: i.qty })), message: gift.message, needsConfirm: !hasAddress },
      mail: (l) => ({ items: list.map((i) => (l === 'en' ? products.get(i.product)?.nameEn : products.get(i.product)?.nameAr || products.get(i.product)?.nameEn)), message: gift.message, needsConfirm: !hasAddress }),
    });
    gifts.push({ gift, name: user.name });
  }
  return gifts;
};

/** @route POST /api/v1/partners/pr/gifts { partners: [id], items, message } (a single `partner` still works) */
export const createGift = asyncHandler(async (req, res) => {
  const { partner, partners, items, message = '' } = req.body;
  const partnerIds = [...new Set([...(Array.isArray(partners) ? partners : []), ...(partner ? [partner] : [])].map(String))];
  const sent = await sendGifts({ partnerIds, items, message, by: req.user._id });
  for (const { gift, name } of sent) log(req, 'create', 'partnerGift', gift._id, name, `Sent a gift to ${name}`);
  const gifts = await Promise.all(sent.map(({ gift }) => giftView(gift)));
  sendResponse(res, { statusCode: 201, message: 'Gifts created', data: { count: gifts.length, gifts } });
});

/** @route POST /api/v1/partners/pr/gifts/:id/cancel — before it was ordered. */
export const cancelGift = asyncHandler(async (req, res) => {
  const gift = await PartnerGift.findById(req.params.id);
  if (!gift) throw new ApiError('Gift not found', 404, { code: 'NOT_FOUND' });
  if (gift.status !== 'waiting_address') throw new ApiError('This gift cannot be cancelled any more', 409, { code: 'BAD_STATE', details: { status: gift.status } });
  gift.status = 'cancelled';
  await gift.save();
  log(req, 'cancel', 'partnerGift', gift._id, String(gift.partner), 'Cancelled a gift');
  sendResponse(res, { message: 'Gift cancelled', data: await giftView(gift) });
});
