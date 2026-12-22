// src/controllers/partners/work.controller.js
//
// Phase 4, the partner's side of «الشغل»: campaigns and the open PR batch (cards, details, apply,
// invitations, withdraw, "remind me"), «منتجاتي» (their PR orders and gifts), and the one PR address.
// Every write needs an active partner (a stopped one gets 403 SUSPENDED).
import asyncHandler from 'express-async-handler';
import CampaignEntry from '../../models/CampaignEntry.js';
import District from '../../models/District.js';
import Governorate from '../../models/Governorate.js';
import Order from '../../models/Order.js';
import PartnerCampaign from '../../models/PartnerCampaign.js';
import PartnerGift from '../../models/PartnerGift.js';
import PrBatch from '../../models/PrBatch.js';
import PrRequest from '../../models/PrRequest.js';
import Shipment from '../../models/Shipment.js';
import User from '../../models/User.js';
import { batchCard, campaignCard, fulfillWaiting, inAudience, langOf, loadProducts, mayApply, orderBriefs, placeEntryOrder, placeRequestOrder, releaseOrder, salesWindow } from '../../services/partners/campaigns/index.js';
import { demoOrdersOf } from '../../services/partners/demo.js';
import { onReceived } from '../../services/partners/content/delivery.js';
import { getPartnerSettings, isPartner } from '../../services/partners/program.js';
import { pickLang, same } from '../../services/partners/shared.js';
import { effectiveTabs } from '../../services/partners/view.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';
import { normalizePhone } from '../../utils/phoneNumber.js';
import { SHIPPED_STATUSES, createPrOrder } from '../../utils/prOrders.js';

const clamp = (text, n) => String(text || '').slice(0, n);
/** Statuses after which the partner may take part again. */
const AGAIN = ['withdrawn', 'expired', 'invite_declined'];
const HELD = ['accepted', 'done', 'invited'];

/** Active partners only (stopped ones can read, not write). */
export const requireActivePartner = (req, res, next) => {
  if (!isPartner(req.user)) return next(new ApiError('Your code is paused', 403, { code: 'SUSPENDED' }));
  return next();
};

const notFound = () => new ApiError('Not found', 404, { code: 'NOT_FOUND' });

const context = async (req) => {
  const settings = await getPartnerSettings();
  return { user: req.user, settings, lang: langOf(req.user, req.query), tabs: effectiveTabs(req.user, settings) };
};

// ── Address ──

const addressLine = (a) => (a?.addressLine ? [a.districtName && a.districtName !== 'Other' ? a.districtName : '', a.governorateName].filter(Boolean).join('، ') : '');
const maskPhone = (phone) => {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length >= 7 ? `${d.slice(0, 3)} •••• ${d.slice(-4)}` : '';
};
const addressView = (user) => {
  const a = user.partner?.prAddress;
  const set = Boolean(a?.addressLine);
  return { set, line: set ? addressLine(a) : '', phoneMasked: set ? maskPhone(a.phone) : '' };
};

/** @route GET /api/v1/partners/me/pr-address */
export const getPrAddress = asyncHandler(async (req, res) => {
  const a = req.user.partner?.prAddress;
  const view = addressView(req.user);
  sendResponse(res, {
    message: 'Address',
    data: {
      address: a?.addressLine ? { governorateId: a.governorateId, governorateName: a.governorateName, districtId: a.districtId ?? null, districtName: a.districtName, addressLine: a.addressLine, phone: a.phone, isOther: Boolean(a.isOther) } : null,
      line: view.line,
      phoneMasked: view.phoneMasked,
    },
  });
});

/** @route PUT /api/v1/partners/me/pr-address — saves it and creates every order that waited for it. */
export const savePrAddress = asyncHandler(async (req, res) => {
  const { governorateId, districtId, addressLine: line, isOther = false } = req.body;
  const phone = normalizePhone(req.body.phone);
  const governorate = await Governorate.findById(governorateId).select('name isActive').lean();
  if (!governorate || governorate.isActive === false) throw new ApiError('Choose the governorate', 400, { code: 'BAD_GOVERNORATE' });
  let district = null;
  if (!isOther && districtId) {
    district = await District.findById(districtId).select('name governorate').lean();
    if (!district || !same(district.governorate, governorate._id)) throw new ApiError('The area is not in this governorate', 400, { code: 'BAD_DISTRICT' });
  }
  const address = {
    governorateId: governorate._id,
    governorateName: governorate.name,
    districtId: district?._id ?? null,
    districtName: district?.name ?? 'Other',
    addressLine: clamp(line, 300),
    phone,
    isOther: !district,
  };
  await User.updateOne({ _id: req.user._id }, { $set: { 'partner.prAddress': address, 'partner.prAddressAt': new Date() } }, { timestamps: false });
  const ordersCreated = await fulfillWaiting(req.user._id);
  sendResponse(res, { message: 'Address saved', data: { address, line: addressLine(address), phoneMasked: maskPhone(phone), ordersCreated } });
});

// ── My entry / request views ──

const isShipped = (brief) => Boolean(brief && (SHIPPED_STATUSES.includes(brief.status) || brief.trackingNo));

const timeline = (doc, source, brief) => {
  const now = new Date();
  const isBatch = 'batch' in doc;
  const reviewUntil = isBatch ? source.closesAt : source.applyUntil;
  return [
    { key: 'applied', at: doc.appliedAt ?? doc.createdAt, done: doc.status !== 'invited' },
    { key: 'review', at: reviewUntil ?? null, done: Boolean(doc.resultSentAt) || Boolean(reviewUntil && +new Date(reviewUntil) <= +now) },
    { key: 'result', at: doc.resultSentAt ?? source.resultAt ?? null, done: Boolean(doc.resultSentAt) },
    { key: 'ship', at: source.shipAt ?? null, done: isShipped(brief) },
    { key: 'deliver', at: doc.deliverBy ?? null, done: Boolean(doc.receivedAt) },
  ];
};

/** What the partner may know of their own entry or request (never the team's draft decision). */
const mineView = (doc, source, brief, products, lang) => {
  const isBatch = 'batch' in doc;
  const p = isBatch ? products?.get(String(doc.product)) : null;
  return {
    _id: doc._id,
    status: doc.status,
    source: doc.source,
    ...(isBatch ? { idea: doc.idea, format: doc.format } : { pitch: doc.pitch }),
    product: p ? { _id: p._id, name: pickLang(lang, p.nameAr, p.nameEn), nameAr: p.nameAr, nameEn: p.nameEn, image: p.images?.[0] ?? null } : null,
    adsConsent: doc.adsConsent,
    reason: doc.status === 'declined' ? doc.reason : '',
    invite: doc.invite ? { message: doc.invite.message, reservedUntil: doc.invite.reservedUntil } : null,
    appliedAt: doc.appliedAt ?? doc.createdAt,
    resultSentAt: doc.resultSentAt ?? null,
    acceptedAt: doc.acceptedAt ?? null,
    order: brief ? { _id: brief._id, orderRef: brief.orderRef, status: brief.status, trackingNo: brief.trackingNo } : null,
    needsAddress: doc.needsAddress,
    receivedAt: doc.receivedAt ?? null,
    deliverBy: doc.deliverBy ?? null,
    ...(isBatch ? {} : { sales: doc.sales ? { value: doc.sales.value, reached: doc.sales.reached, windowEnd: doc.sales.windowEnd } : null }),
    timeline: timeline(doc, source, brief),
  };
};

// ── The lists ──

const heldCounts = async (campaignIds) => {
  const rows = await CampaignEntry.aggregate([{ $match: { campaign: { $in: campaignIds }, status: { $in: HELD } } }, { $group: { _id: '$campaign', n: { $sum: 1 } } }]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
};

const batchTaken = async (batchIds) => {
  const rows = await PrRequest.aggregate([{ $match: { batch: { $in: batchIds }, status: { $in: ['accepted', 'done'] } } }, { $group: { _id: '$batch', n: { $sum: 1 } } }]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
};

const nextStep = (doc, source, brief) => {
  const isBatch = 'batch' in doc;
  if (doc.status === 'applied') return { kind: 'result', at: source.resultAt ?? null };
  if (doc.status === 'accepted') {
    if (doc.receivedAt || isShipped(brief)) return { kind: 'deliver', at: doc.deliverBy ?? null };
    if (isBatch || source.reward?.bundle?.length) return { kind: 'ship', at: source.shipAt ?? null };
    return { kind: 'deliver', at: null };
  }
  return { kind: 'done', at: doc.resultSentAt ?? doc.withdrawnAt ?? doc.doneAt ?? null };
};

/** @route GET /api/v1/partners/me/campaigns */
export const myCampaigns = asyncHandler(async (req, res) => {
  const { user, settings, lang, tabs } = await context(req);
  const now = new Date();
  const [entries, requests] = await Promise.all([CampaignEntry.find({ partner: user._id }).lean(), PrRequest.find({ partner: user._id }).lean()]);
  const entryOf = new Map(entries.map((e) => [String(e.campaign), e]));
  const requestOf = new Map(requests.map((r) => [String(r.batch), r]));

  const [campaigns, batches] = await Promise.all([
    PartnerCampaign.find({ $or: [{ _id: { $in: entries.map((e) => e.campaign) } }, tabs.campaigns ? { status: { $in: ['open', 'closed', 'running'] } } : { _id: null }] }).lean(),
    PrBatch.find({ $or: [{ _id: { $in: requests.map((r) => r.batch) } }, tabs.pr ? { status: { $in: ['open', 'closed'] } } : { _id: null }] }).lean(),
  ]);
  const products = await loadProducts([...campaigns.flatMap((c) => [...(c.reward?.bundle ?? []).map((b) => b.product), ...(c.boost?.products ?? [])]), ...batches.flatMap((b) => b.products.map((l) => l.product)), ...requests.map((r) => r.product)]);
  const [held, taken, briefs] = await Promise.all([heldCounts(campaigns.map((c) => c._id)), batchTaken(batches.map((b) => b._id)), orderBriefs([...entries.map((e) => e.order), ...requests.map((r) => r.order)])]);
  const cardOf = (c) => campaignCard(c, { lang, products, entry: entryOf.get(String(c._id)), taken: held.get(String(c._id)) ?? 0, settings, user });
  const bCard = (b) => batchCard(b, { lang, products, request: requestOf.get(String(b._id)), taken: taken.get(String(b._id)) ?? 0 });
  const freeToJoin = (doc) => !doc || AGAIN.includes(doc.status);
  const live = (doc) => !doc.invite?.reservedUntil || +new Date(doc.invite.reservedUntil) > +now;

  const open = [];
  const closed = [];
  const invites = [];
  for (const c of campaigns) {
    const entry = entryOf.get(String(c._id));
    const visible = tabs.campaigns && inAudience(c, user, settings);
    if (entry?.status === 'invited' && live(entry) && ['open', 'closed', 'running'].includes(c.status)) invites.push(cardOf(c));
    else if (visible && freeToJoin(entry)) {
      if (c.kind === 'boost') {
        if (c.status === 'running' && (!c.startsAt || +new Date(c.startsAt) <= +now) && (!c.endsAt || +new Date(c.endsAt) > +now)) open.push(cardOf(c));
      } else if (c.status === 'open') open.push(cardOf(c));
      else if (c.status === 'closed') closed.push({ at: c.updatedAt, card: cardOf(c) });
    }
  }
  for (const b of batches) {
    const request = requestOf.get(String(b._id));
    if (request?.status === 'invited' && live(request) && ['open', 'closed'].includes(b.status)) invites.push(bCard(b));
    else if (tabs.pr && freeToJoin(request)) {
      if (b.status === 'open') open.push(bCard(b));
      else if (b.status === 'closed') closed.push({ at: b.updatedAt, card: bCard(b) });
    }
  }

  const campaignById = new Map(campaigns.map((c) => [String(c._id), c]));
  const batchById = new Map(batches.map((b) => [String(b._id), b]));
  const mine = [];
  const shown = ['applied', 'accepted', 'declined', 'next', 'done', 'withdrawn'];
  for (const e of entries.filter((x) => shown.includes(x.status))) {
    const c = campaignById.get(String(e.campaign));
    if (!c) continue;
    const first = c.reward?.bundle?.[0] ? products.get(String(c.reward.bundle[0].product)) : null;
    mine.push({
      _id: e._id,
      type: 'campaign',
      ref: c._id,
      title: pickLang(lang, c.titleAr, c.titleEn),
      titleAr: c.titleAr,
      titleEn: c.titleEn,
      reward: { cash: c.reward?.cash ?? 0, product: first ? { name: pickLang(lang, first.nameAr, first.nameEn), image: first.images?.[0] ?? null } : null },
      status: e.status,
      statusAt: e.doneAt ?? e.withdrawnAt ?? e.resultSentAt ?? e.appliedAt ?? e.createdAt,
      next: nextStep(e, c, briefs.get(String(e.order))),
    });
  }
  for (const r of requests.filter((x) => shown.includes(x.status))) {
    const b = batchById.get(String(r.batch));
    if (!b) continue;
    const p = products.get(String(r.product));
    mine.push({
      _id: r._id,
      type: 'batch',
      ref: b._id,
      title: pickLang(lang, b.titleAr, b.titleEn),
      titleAr: b.titleAr,
      titleEn: b.titleEn,
      reward: { cash: 0, product: p ? { name: pickLang(lang, p.nameAr, p.nameEn), image: p.images?.[0] ?? null } : null },
      status: r.status,
      statusAt: r.withdrawnAt ?? r.resultSentAt ?? r.createdAt,
      next: nextStep(r, b, briefs.get(String(r.order))),
    });
  }
  mine.sort((a, b) => +new Date(b.statusAt) - +new Date(a.statusAt));

  sendResponse(res, {
    message: 'Campaigns',
    data: {
      open,
      closed: closed.sort((a, b) => +new Date(b.at) - +new Date(a.at)).slice(0, 3).map((x) => x.card),
      invites,
      mine,
      counts: { open: open.length, mine: mine.length },
      remind: { campaigns: Boolean(user.partner?.remind?.campaigns), batch: Boolean(user.partner?.remind?.batch) },
    },
  });
});

// ── Details ──

const loadCampaign = async (id) => {
  const c = await PartnerCampaign.findById(id).lean();
  if (!c || c.status === 'draft') throw notFound();
  return c;
};

/** @route GET /api/v1/partners/me/campaigns/:id */
export const myCampaign = asyncHandler(async (req, res) => {
  const { user, settings, lang, tabs } = await context(req);
  const c = await loadCampaign(req.params.id);
  const entry = await CampaignEntry.findOne({ campaign: c._id, partner: user._id }).lean();
  if (!entry && !(tabs.campaigns && inAudience(c, user, settings))) throw notFound();
  const products = await loadProducts([...(c.reward?.bundle ?? []).map((b) => b.product), ...(c.boost?.products ?? [])]);
  const [held, briefs] = await Promise.all([heldCounts([c._id]), orderBriefs([entry?.order])]);
  const card = campaignCard(c, { lang, products, entry, taken: held.get(String(c._id)) ?? 0, settings, user });
  const brief = entry?.order ? briefs.get(String(entry.order)) : null;
  sendResponse(res, {
    message: 'Campaign',
    data: {
      ...card,
      goal: pickLang(lang, c.goalAr, c.goalEn),
      goalAr: c.goalAr,
      goalEn: c.goalEn,
      dos: (c.dos ?? []).map((d) => ({ ar: d.ar, en: d.en })),
      donts: (c.donts ?? []).map((d) => ({ ar: d.ar, en: d.en })),
      exampleUrl: c.exampleUrl ?? null,
      content: c.content ?? null,
      sales: c.sales ? { metric: c.sales.metric, target: c.sales.target, days: c.sales.days } : null,
      ideasAr: [],
      ideasEn: [],
      ideas: [],
      products: [],
      deliverDays: c.content?.deliverDays ?? 14,
      mine: entry ? mineView(entry, c, brief, products, lang) : null,
      address: addressView(user),
    },
  });
});

const loadBatchFor = async (req, which) => {
  const b = which === 'open' ? await PrBatch.findOne({ status: 'open' }).lean() : await PrBatch.findById(req.params.id).lean();
  if (!b || b.status === 'draft') throw notFound();
  return b;
};

const batchDetail = async (req, b) => {
  const { user, lang, tabs } = await context(req);
  const request = await PrRequest.findOne({ batch: b._id, partner: user._id }).lean();
  if (!request && !(tabs.pr && ['open', 'closed'].includes(b.status))) throw notFound();
  const products = await loadProducts(b.products.map((l) => l.product).concat(request?.product ?? []));
  const [taken, briefs, perProduct] = await Promise.all([
    batchTaken([b._id]),
    orderBriefs([request?.order]),
    PrRequest.aggregate([{ $match: { batch: b._id, status: { $in: ['accepted', 'done'] } } }, { $group: { _id: '$product', n: { $sum: 1 } } }]),
  ]);
  const card = batchCard(b, { lang, products, request, taken: taken.get(String(b._id)) ?? 0 });
  const brief = request?.order ? briefs.get(String(request.order)) : null;
  const ideas = (lang === 'en' ? b.ideasEn : b.ideasAr)?.length ? (lang === 'en' ? b.ideasEn : b.ideasAr) : lang === 'en' ? b.ideasAr : b.ideasEn;
  return {
    ...card,
    goal: '',
    goalAr: '',
    goalEn: '',
    dos: [],
    donts: [],
    exampleUrl: null,
    content: { min: b.content?.min, deliverDays: b.content?.deliverDays ?? 14, tag: b.content?.tag },
    sales: null,
    ideasAr: b.ideasAr ?? [],
    ideasEn: b.ideasEn ?? [],
    ideas,
    products: b.products
      .filter((l) => l.units > 0)
      .map((l) => {
        const p = products.get(String(l.product));
        const chosen = perProduct.find((x) => same(x._id, l.product))?.n ?? 0;
        const text = pickLang(lang, p?.descriptionAr, p?.description) || '';
        return { _id: l.product, name: pickLang(lang, p?.nameAr, p?.nameEn), nameAr: p?.nameAr ?? '', nameEn: p?.nameEn ?? '', image: p?.images?.[0] ?? null, tagline: text.split('\n')[0].slice(0, 80), available: chosen < l.units && p?.isActive !== false };
      }),
    deliverDays: b.content?.deliverDays ?? 14,
    mine: request ? mineView(request, b, brief, products, lang) : null,
    address: addressView(user),
  };
};

/** @route GET /api/v1/partners/me/batches/open */
export const myOpenBatch = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Batch', data: await batchDetail(req, await loadBatchFor(req, 'open')) });
});

/** @route GET /api/v1/partners/me/batches/:id */
export const myBatch = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Batch', data: await batchDetail(req, await loadBatchFor(req, 'id')) });
});

// ── Apply ──

/** @route POST /api/v1/partners/me/campaigns/:id/apply { pitch?, adsConsent } */
export const applyCampaign = asyncHandler(async (req, res) => {
  const { user, settings } = await context(req);
  const c = await loadCampaign(req.params.id);
  if (!['content', 'sales'].includes(c.kind) || !mayApply(user, settings, { audience: c, tab: 'campaigns' })) throw new ApiError('This campaign is not open for you', 409, { code: 'NOT_ALLOWED' });
  if (c.status !== 'open' || (c.applyUntil && +new Date(c.applyUntil) <= Date.now())) throw new ApiError('Applications are closed', 409, { code: 'CLOSED' });
  const existing = await CampaignEntry.findOne({ campaign: c._id, partner: user._id });
  if (existing && !AGAIN.includes(existing.status)) throw new ApiError('You are already in this campaign', 409, { code: 'ALREADY_IN' });
  const data = { source: 'applied', status: 'applied', decision: null, reason: '', pitch: clamp(req.body.pitch, 500), adsConsent: true, appliedAt: new Date(), withdrawnAt: null, withdrawReason: '', invite: null };
  const entry = existing ? Object.assign(existing, data) : new CampaignEntry({ campaign: c._id, partner: user._id, ...data });
  await entry.save();
  sendResponse(res, { statusCode: 201, message: 'Applied', data: { _id: entry._id, status: entry.status, source: entry.source, appliedAt: entry.appliedAt } });
});

/** @route POST /api/v1/partners/me/batches/:id/apply { product, format, idea, adsConsent } */
export const applyBatch = asyncHandler(async (req, res) => {
  const { user, tabs } = await context(req);
  const b = await loadBatchFor(req, 'id');
  if (!isPartner(user) || !tabs.pr) throw new ApiError('This batch is not open for you', 409, { code: 'NOT_ALLOWED' });
  if (b.status !== 'open' || (b.closesAt && +new Date(b.closesAt) <= Date.now())) throw new ApiError('Applications are closed', 409, { code: 'CLOSED' });
  const { product, format, idea } = req.body;
  if (!b.products.some((l) => l.units > 0 && same(l.product, product))) throw new ApiError('This product is not in the batch', 409, { code: 'PRODUCT_NOT_IN_BATCH' });
  const existing = await PrRequest.findOne({ batch: b._id, partner: user._id });
  if (existing && !AGAIN.includes(existing.status)) throw new ApiError('You are already in this batch', 409, { code: 'ALREADY_IN' });
  const data = {
    source: 'applied',
    status: 'applied',
    product,
    format,
    idea: { hook: clamp(idea.hook, 300), shows: clamp(idea.shows, 500), why: clamp(idea.why, 300), extra: clamp(idea.extra, 300) },
    adsConsent: true,
    decision: null,
    reason: '',
    rating: null,
    withdrawnAt: null,
    withdrawReason: '',
    invite: null,
  };
  const request = existing ? Object.assign(existing, data) : new PrRequest({ batch: b._id, partner: user._id, ...data });
  await request.save();
  sendResponse(res, { statusCode: 201, message: 'Applied', data: { _id: request._id, status: request.status, source: request.source, createdAt: request.createdAt } });
});

// ── Invitations ──

const inviteState = (doc) => {
  if (doc.status !== 'invited') throw new ApiError('There is no open invitation', 409, { code: 'NOT_INVITED', details: { status: doc.status } });
  return doc.invite?.reservedUntil && +new Date(doc.invite.reservedUntil) <= Date.now() ? 'expired' : 'live';
};

/** @route POST /api/v1/partners/me/campaigns/:id/invite { accept, adsConsent? } */
export const answerCampaignInvite = asyncHandler(async (req, res) => {
  const { user } = await context(req);
  const c = await loadCampaign(req.params.id);
  const entry = await CampaignEntry.findOne({ campaign: c._id, partner: user._id });
  if (!entry) throw notFound();
  if (inviteState(entry) === 'expired') {
    entry.status = 'expired';
    await entry.save();
    throw new ApiError('The invitation expired', 409, { code: 'INVITE_EXPIRED' });
  }
  if (!['open', 'closed', 'running'].includes(c.status)) throw new ApiError('The campaign is over', 409, { code: 'CLOSED' });
  if (!req.body.accept) {
    entry.status = 'invite_declined';
    await entry.save();
    return sendResponse(res, { message: 'Declined', data: { _id: entry._id, status: entry.status } });
  }
  if (req.body.adsConsent !== true) throw new ApiError('Allow Oxxila to use your content in ads to continue', 400, { code: 'CONSENT_REQUIRED' });
  const now = new Date();
  entry.status = 'accepted';
  entry.decision = 'accepted';
  entry.adsConsent = true;
  entry.acceptedAt = now;
  entry.resultSentAt = now;
  if (c.kind === 'sales') entry.sales = { value: 0, reached: false, reachedAt: null, ...salesWindow(c, now) };
  await entry.save();
  await placeEntryOrder(entry, c);
  sendResponse(res, { message: 'Accepted', data: { _id: entry._id, status: entry.status, needsAddress: entry.needsAddress, order: entry.order } });
});

/** @route POST /api/v1/partners/me/batches/:id/invite { accept, product?, adsConsent? } */
export const answerBatchInvite = asyncHandler(async (req, res) => {
  const { user } = await context(req);
  const b = await loadBatchFor(req, 'id');
  const request = await PrRequest.findOne({ batch: b._id, partner: user._id });
  if (!request) throw notFound();
  if (inviteState(request) === 'expired') {
    request.status = 'expired';
    await request.save();
    throw new ApiError('The invitation expired', 409, { code: 'INVITE_EXPIRED' });
  }
  if (!req.body.accept) {
    request.status = 'invite_declined';
    await request.save();
    return sendResponse(res, { message: 'Declined', data: { _id: request._id, status: request.status } });
  }
  if (req.body.adsConsent !== true) throw new ApiError('Allow Oxxila to use your content in ads to continue', 400, { code: 'CONSENT_REQUIRED' });
  const offered = request.invite?.products?.length ? request.invite.products : b.products.map((l) => l.product);
  const product = req.body.product;
  if (!product || !offered.some((id) => same(id, product)) || !b.products.some((l) => same(l.product, product))) throw new ApiError('Choose one of the offered products', 409, { code: 'PRODUCT_NOT_IN_BATCH' });
  const units = b.products.find((l) => same(l.product, product)).units;
  const taken = await PrRequest.countDocuments({ batch: b._id, product, _id: { $ne: request._id }, $or: [{ status: { $in: ['accepted', 'done'] } }, { status: 'applied', decision: 'accepted' }] });
  if (taken + 1 > units) throw new ApiError('No units left for this product', 409, { code: 'UNITS_FULL', details: { product, units } });
  const now = new Date();
  request.status = 'accepted';
  request.decision = 'accepted';
  request.product = product;
  request.format = request.format ?? b.content?.min ?? 'reel';
  request.adsConsent = true;
  request.acceptedAt = now;
  request.resultSentAt = now;
  await request.save();
  await placeRequestOrder(request, b);
  sendResponse(res, { message: 'Accepted', data: { _id: request._id, status: request.status, needsAddress: request.needsAddress, order: request.order } });
});

// ── Withdraw ──

const withdraw = async (doc, reason) => {
  if (!['applied', 'invited', 'accepted'].includes(doc.status)) throw new ApiError('You cannot withdraw now', 409, { code: 'NOT_ALLOWED', details: { status: doc.status } });
  if (doc.status === 'accepted') await releaseOrder(doc);
  doc.status = doc.status === 'invited' ? 'invite_declined' : 'withdrawn';
  doc.withdrawnAt = new Date();
  doc.withdrawReason = clamp(reason, 300);
  doc.needsAddress = false;
  await doc.save();
};

/** @route POST /api/v1/partners/me/campaigns/:id/withdraw { reason? } */
export const withdrawCampaign = asyncHandler(async (req, res) => {
  const entry = await CampaignEntry.findOne({ campaign: req.params.id, partner: req.user._id });
  if (!entry) throw notFound();
  await withdraw(entry, req.body?.reason);
  sendResponse(res, { message: 'Withdrawn', data: { _id: entry._id, status: entry.status } });
});

/** @route POST /api/v1/partners/me/batches/:id/withdraw { reason? } */
export const withdrawBatch = asyncHandler(async (req, res) => {
  const request = await PrRequest.findOne({ batch: req.params.id, partner: req.user._id });
  if (!request) throw notFound();
  await withdraw(request, req.body?.reason);
  sendResponse(res, { message: 'Withdrawn', data: { _id: request._id, status: request.status } });
});

/** @route POST /api/v1/partners/me/remind { kind, on } */
export const remind = asyncHandler(async (req, res) => {
  const { kind, on } = req.body;
  await User.updateOne({ _id: req.user._id }, { $set: { [`partner.remind.${kind}`]: on ? new Date() : null } }, { timestamps: false });
  sendResponse(res, { message: 'Saved', data: { kind, on: Boolean(on) } });
});

// ── منتجاتي ──

const itemsView = (items, lang) => items.map((i) => ({ name: pickLang(lang, i.nameAr || i.name, i.nameEn || i.name), image: i.image ?? null, qty: i.quantity }));

const buildRows = async (user, lang, onlyOrderId = null) => {
  const [real, samples] = await Promise.all([
    Order.find({ 'pr.partner': user._id, orderStatus: { $nin: ['cancelled', 'returned'] }, ...(onlyOrderId ? { _id: onlyOrderId } : {}) }).sort({ createdAt: -1 }).lean(),
    demoOrdersOf(user._id, onlyOrderId),
  ]);
  const orders = [...real, ...samples];
  const ids = orders.map((o) => o._id);
  const [shipments, entries, requests, gifts] = await Promise.all([
    Shipment.find({ order: { $in: ids } }).select('order trackingNumber assignedAt status').lean(),
    CampaignEntry.find({ order: { $in: ids } }).populate('campaign', 'titleAr titleEn shipAt content').lean(),
    PrRequest.find({ order: { $in: ids } }).populate('batch', 'titleAr titleEn number shipAt content').lean(),
    PartnerGift.find({ order: { $in: ids } }).lean(),
  ]);
  return orders.map((o) => {
    const shipment = shipments.find((s) => same(s.order, o._id) && s.status !== 'cancelled');
    const entry = entries.find((e) => same(e.order, o._id));
    const request = requests.find((r) => same(r.order, o._id));
    const gift = gifts.find((g) => same(g.order, o._id));
    const doc = entry ?? request ?? gift;
    const src = entry?.campaign ?? request?.batch ?? null;
    const delivered = o.orderStatus === 'delivered' || Boolean(doc?.receivedAt);
    const shipped = SHIPPED_STATUSES.includes(o.orderStatus) || Boolean(shipment?.trackingNumber);
    return {
      row: {
        _id: o._id,
        source: { kind: o.pr.kind, ref: o.pr.ref, item: entry?._id ?? request?._id ?? null, title: src ? pickLang(lang, src.titleAr, src.titleEn) : lang === 'en' ? 'A gift from Oxxila' : 'هدية من أوكسيلا' },
        items: itemsView(o.items, lang),
        status: delivered ? 'delivered' : shipped ? 'shipped' : 'preparing',
        shipAt: shipment?.assignedAt ?? src?.shipAt ?? null,
        trackingNo: shipment?.trackingNumber ?? o.trackingNumber ?? null,
        expectedAt: null,
        receivedAt: doc?.receivedAt ?? null,
        deliverBy: doc?.deliverBy ?? null,
        contentState: doc?.delivery?.state ?? null,
      },
      order: o,
      received: delivered,
    };
  });
};

const giftCard = (g, lang, products) => ({
  _id: g._id,
  items: g.items.map((i) => ({ name: pickLang(lang, products.get(String(i.product))?.nameAr, products.get(String(i.product))?.nameEn), image: products.get(String(i.product))?.images?.[0] ?? null, qty: i.qty })),
  message: g.message,
  createdAt: g.createdAt,
  status: g.status,
});

/** @route GET /api/v1/partners/me/products */
export const myProducts = asyncHandler(async (req, res) => {
  const { user, lang } = await context(req);
  const [rows, gifts] = await Promise.all([buildRows(user, lang), PartnerGift.find({ partner: user._id, status: 'waiting_address' }).sort({ createdAt: -1 }).lean()]);
  const products = await loadProducts(gifts.flatMap((g) => g.items.map((i) => i.product)));
  sendResponse(res, {
    message: 'Products',
    data: { waiting: gifts.map((g) => giftCard(g, lang, products)), onWay: rows.filter((r) => !r.received).map((r) => r.row), received: rows.filter((r) => r.received).map((r) => r.row) },
  });
});

/** @route GET /api/v1/partners/me/products/:orderId — the tracking page. */
export const myProduct = asyncHandler(async (req, res) => {
  const { user, lang } = await context(req);
  const [found] = await buildRows(user, lang, req.params.orderId);
  if (!found) throw notFound();
  const o = found.order;
  const a = o.shippingAddress;
  sendResponse(res, {
    message: 'Product',
    data: {
      ...found.row,
      steps: [
        { key: 'address', at: o.createdAt, done: true },
        { key: 'left', at: found.row.shipAt, done: found.row.status !== 'preparing' },
        { key: 'onway', at: found.row.expectedAt, done: found.row.status !== 'preparing' },
        { key: 'received', at: found.row.receivedAt, done: found.row.status === 'delivered' },
      ],
      address: { line: [a.districtName && a.districtName !== 'Other' ? a.districtName : '', a.governorateName].filter(Boolean).join('، '), phoneMasked: maskPhone(a.phone), set: true },
    },
  });
});

/** @route POST /api/v1/partners/me/products/:orderId/received — «وصلني». Idempotent. */
export const markReceived = asyncHandler(async (req, res) => {
  const order = (await Order.findOne({ _id: req.params.orderId, 'pr.partner': req.user._id }).select('_id').lean()) ?? (await demoOrdersOf(req.user._id, req.params.orderId))[0];
  if (!order) throw notFound();
  const now = new Date();
  const [entry, request, gift] = await Promise.all([
    CampaignEntry.findOne({ order: order._id }).populate('campaign'),
    PrRequest.findOne({ order: order._id }).populate('batch'),
    PartnerGift.findOne({ order: order._id }),
  ]);
  // Phase 5: the receipt starts the delivery clock (also after a problem was answered with a resend).
  if (entry && !entry.receivedAt) await onReceived({ kind: 'campaign', doc: entry, parent: entry.campaign.toObject?.() ?? entry.campaign }, now);
  if (request && !request.receivedAt) await onReceived({ kind: 'batch', doc: request, parent: request.batch.toObject?.() ?? request.batch }, now);
  if (gift && !gift.receivedAt) {
    gift.receivedAt = now;
    await gift.save();
  }
  const [found] = await buildRows(req.user, langOf(req.user, req.query), order._id);
  sendResponse(res, { message: 'Received', data: found?.row ?? null });
});

// ── Gifts ──

const loadGift = async (req) => {
  const g = await PartnerGift.findOne({ _id: req.params.id, partner: req.user._id });
  if (!g) throw notFound();
  return g;
};

/** @route GET /api/v1/partners/me/gifts/:id */
export const myGift = asyncHandler(async (req, res) => {
  const g = await loadGift(req);
  const products = await loadProducts(g.items.map((i) => i.product));
  sendResponse(res, { message: 'Gift', data: { ...giftCard(g, langOf(req.user, req.query), products), order: g.order, address: addressView(req.user) } });
});

/** @route POST /api/v1/partners/me/gifts/:id/confirm — the address is right, send it. */
export const confirmGift = asyncHandler(async (req, res) => {
  const g = await loadGift(req);
  if (g.status !== 'waiting_address') throw new ApiError('This gift is not waiting for you', 409, { code: 'BAD_STATE', details: { status: g.status } });
  if (!req.user.partner?.prAddress?.addressLine) throw new ApiError('Add your address first', 409, { code: 'ADDRESS_NEEDED' });
  const claimed = await PartnerGift.findOneAndUpdate({ _id: g._id, status: 'waiting_address' }, { $set: { status: 'ordered' } });
  if (!claimed) throw new ApiError('This gift is not waiting for you', 409, { code: 'BAD_STATE' });
  try {
    const order = await createPrOrder({ partnerId: req.user._id, items: g.items, pr: { kind: 'gift', ref: g._id } });
    g.order = order._id;
    g.status = 'ordered';
    await g.save();
  } catch (error) {
    await PartnerGift.updateOne({ _id: g._id }, { $set: { status: 'waiting_address' } });
    throw error;
  }
  sendResponse(res, { message: 'On its way', data: { _id: g._id, status: g.status, order: g.order } });
});

/** @route POST /api/v1/partners/me/gifts/:id/decline */
export const declineGift = asyncHandler(async (req, res) => {
  const g = await loadGift(req);
  if (g.status !== 'waiting_address') throw new ApiError('This gift is not waiting for you', 409, { code: 'BAD_STATE', details: { status: g.status } });
  g.status = 'declined';
  await g.save();
  sendResponse(res, { message: 'Declined', data: { _id: g._id, status: g.status } });
});
