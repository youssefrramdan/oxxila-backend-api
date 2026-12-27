// src/controllers/topBar.controller.js
//
// Storefront top bar: admin slides (manual or linked to a promotion / offer / coupon / signup gift)
// plus bar settings. The public endpoint returns only slides that are live right now, with their
// source details resolved (countdown end, coupon code, link href) so the storefront just draws them.
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Category from '../models/Category.js';
import Coupon from '../models/Coupon.js';
import Offer from '../models/Offer.js';
import Product from '../models/Product.js';
import Promotion from '../models/Promotion.js';
import TopBarSettings from '../models/TopBarSettings.js';
import TopBarSlide from '../models/TopBarSlide.js';
import ApiError from '../utils/apiError.js';
import sendResponse from '../utils/apiResponse.js';
import { recordAdminActivity } from '../utils/adminActivity.js';
import { getLoyaltySettings } from '../utils/loyalty.js';

const SLIDE_FIELDS = [
  'source',
  'ref',
  'titleAr',
  'titleEn',
  'subtitleAr',
  'subtitleEn',
  'ctaAr',
  'ctaEn',
  'link',
  'countdown',
  'endsAt',
  'startsAt',
  'theme',
  'audience',
  'isActive',
];
const pick = (body) => Object.fromEntries(SLIDE_FIELDS.filter((k) => body?.[k] !== undefined).map((k) => [k, body[k]]));
const ids = (list, source) => list.filter((s) => s.source === source && s.ref).map((s) => s.ref);
const inWindow = (start, end, now) => (!start || new Date(start) <= now) && (!end || new Date(end) > now);

/**
 * Settings singleton. Created on first use — at that moment the bar's old behaviour is carried over:
 * one slide per promotion that had "show in banner" on, plus the guests' signup-gift slide.
 */
export const getTopBarSettingsDoc = async () => {
  const existing = await TopBarSettings.findOne({ key: 'main' });
  if (existing) return existing;
  const settings = await TopBarSettings.create({ key: 'main' });
  if ((await TopBarSlide.estimatedDocumentCount()) === 0) {
    const promos = await Promotion.find({ showBanner: { $ne: false }, endDate: { $gt: new Date() } })
      .sort({ endDate: 1 })
      .select('_id')
      .lean();
    await TopBarSlide.insertMany([
      { source: 'signup', audience: 'guests', order: 0, link: { type: 'none', value: '' } },
      ...promos.map((p, i) => ({ source: 'promotion', ref: p._id, order: i + 1 })),
    ]);
  }
  return settings;
};

const settingsView = (s) => ({ enabled: s.enabled, rotateSeconds: s.rotateSeconds, dismissible: s.dismissible });

/** Source details + live status for each slide (one query per source type). */
const resolveSlides = async (slides, now = new Date()) => {
  const [promotions, offers, coupons, loyalty] = await Promise.all([
    Promotion.find({ _id: { $in: ids(slides, 'promotion') } }).lean(),
    Offer.find({ _id: { $in: ids(slides, 'offer') } })
      .populate('product', 'nameAr nameEn slug isActive')
      .lean(),
    Coupon.find({ _id: { $in: ids(slides, 'coupon') } }).lean(),
    slides.some((s) => s.source === 'signup') ? getLoyaltySettings() : null,
  ]);
  const byId = (list) => new Map(list.map((d) => [String(d._id), d]));
  const promoMap = byId(promotions);
  const offerMap = byId(offers);
  const couponMap = byId(coupons);

  // Link targets: product / category ids → storefront slugs.
  const productIds = slides.filter((s) => s.link?.type === 'product' && mongoose.isValidObjectId(s.link.value)).map((s) => s.link.value);
  const categoryIds = slides.filter((s) => s.link?.type === 'category' && mongoose.isValidObjectId(s.link.value)).map((s) => s.link.value);
  const [linkProducts, linkCategories] = await Promise.all([
    productIds.length ? Product.find({ _id: { $in: productIds } }).select('slug nameAr nameEn').lean() : [],
    categoryIds.length ? Category.find({ _id: { $in: categoryIds } }).select('slug nameAr nameEn').lean() : [],
  ]);
  const productMap = byId(linkProducts);
  const categoryMap = byId(linkCategories);

  return slides.map((slide) => {
    let data = null;
    let sourceLive = true;
    let endsAt = slide.endsAt ?? null;
    let startsAt = slide.startsAt ?? null;
    let href = null;
    let linkLabel = null;

    if (slide.source === 'promotion') {
      const p = promoMap.get(String(slide.ref));
      if (p) {
        data = {
          type: p.type,
          nameAr: p.nameAr,
          nameEn: p.nameEn,
          buyQuantity: p.buyQuantity,
          freeQuantity: p.freeQuantity,
          discountPercent: p.discountPercent ?? null,
          minSubtotal: p.minSubtotal,
          scope: p.scope ?? 'all',
        };
        sourceLive = p.isActive && inWindow(p.startDate, p.endDate, now);
        endsAt = p.endDate;
        startsAt = startsAt ?? p.startDate;
        href = '/shop';
      }
    } else if (slide.source === 'offer') {
      const o = offerMap.get(String(slide.ref));
      if (o) {
        data = {
          discountPercent: o.discountPercent,
          discountAmount: o.discountAmount,
          productNameAr: o.product?.nameAr || o.product?.nameEn || '',
          productNameEn: o.product?.nameEn || '',
        };
        sourceLive = o.isActive !== false && o.product?.isActive !== false && inWindow(o.startDate, o.endDate, now);
        endsAt = o.endDate;
        startsAt = startsAt ?? o.startDate;
        href = o.product?.slug ? `/products/${o.product.slug}` : '/shop';
      }
    } else if (slide.source === 'coupon') {
      const c = couponMap.get(String(slide.ref));
      if (c) {
        data = {
          code: c.code,
          discountType: c.discountType,
          discountValue: c.discountValue,
          minOrderAmount: c.minOrderAmount || 0,
        };
        const exhausted = c.maxUsage != null && c.usageCount >= c.maxUsage;
        sourceLive = c.isActive && !exhausted && (!c.expiresAt || new Date(c.expiresAt) > now);
        endsAt = c.expiresAt ?? null;
        href = '/shop';
      }
    } else if (slide.source === 'signup') {
      data = { points: loyalty?.signupBonusPoints ?? 0 };
      sourceLive = data.points > 0;
      href = '/register';
    }

    // An explicit link always wins over the source's default target.
    const link = slide.link ?? { type: 'none', value: '' };
    if (link.type === 'url' && link.value) href = link.value;
    else if (link.type === 'shop') href = '/shop';
    else if (link.type === 'product') {
      const p = productMap.get(String(link.value));
      href = p?.slug ? `/products/${p.slug}` : href;
      linkLabel = p ? p.nameAr || p.nameEn : null;
    } else if (link.type === 'category') {
      const c = categoryMap.get(String(link.value));
      href = c?.slug ? `/categories/${c.slug}` : href;
      linkLabel = c ? c.nameAr || c.nameEn : null;
    }

    const missing = slide.source !== 'manual' && slide.source !== 'signup' && !data;
    let status = 'live';
    if (missing) status = 'missing';
    else if (!slide.isActive) status = 'hidden';
    else if (!sourceLive) status = 'sourceOff';
    else if (slide.startsAt && new Date(slide.startsAt) > now) status = 'scheduled';
    else if (slide.source !== 'manual' && startsAt && new Date(startsAt) > now) status = 'scheduled';
    else if (endsAt && new Date(endsAt) <= now) status = 'ended';

    return {
      _id: slide._id,
      source: slide.source,
      ref: slide.ref ?? null,
      titleAr: slide.titleAr,
      titleEn: slide.titleEn,
      subtitleAr: slide.subtitleAr,
      subtitleEn: slide.subtitleEn,
      ctaAr: slide.ctaAr,
      ctaEn: slide.ctaEn,
      link,
      linkLabel,
      href,
      countdown: slide.countdown,
      endsAt: endsAt ? new Date(endsAt).toISOString() : null,
      startsAt: slide.startsAt ?? null,
      theme: slide.theme,
      audience: slide.audience,
      isActive: slide.isActive,
      order: slide.order,
      status,
      data,
    };
  });
};

/** @route GET /api/v1/top-bar — public: live slides + settings */
export const getPublicTopBar = asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'public, max-age=30');
  sendResponse(res, { message: 'Top bar', data: await loadPublicTopBar() });
});

/** What the storefront draws; also written into the served pages (routes/seo.routes.js). */
export const loadPublicTopBar = async () => {
  const settings = await getTopBarSettingsDoc();
  const slides = settings.enabled
    ? (await resolveSlides(await TopBarSlide.find({ isActive: true }).sort({ order: 1, createdAt: 1 }).lean())).filter(
        (s) => s.status === 'live'
      )
    : [];
  return {
    settings: settingsView(settings),
    slides: slides.map(({ status, ref, order, isActive, startsAt, link, linkLabel, ...rest }) => rest),
  };
};

/** @route GET /api/v1/top-bar/manage — admin: every slide with its status */
export const getAdminTopBar = asyncHandler(async (req, res) => {
  const settings = await getTopBarSettingsDoc();
  const slides = await resolveSlides(await TopBarSlide.find().sort({ order: 1, createdAt: 1 }).lean());
  sendResponse(res, { message: 'Top bar', data: { settings: settingsView(settings), slides } });
});

/** @route PUT /api/v1/top-bar/settings */
export const updateTopBarSettings = asyncHandler(async (req, res) => {
  const settings = await getTopBarSettingsDoc();
  for (const key of ['enabled', 'rotateSeconds', 'dismissible']) {
    if (req.body?.[key] !== undefined) settings[key] = req.body[key];
  }
  settings.updatedBy = req.user._id;
  await settings.save();
  recordAdminActivity(req, { tab: 'promotions', action: 'update', resourceType: 'topBar', resourceId: settings._id, summary: 'Updated top bar settings' });
  sendResponse(res, { message: 'Top bar settings saved', data: settingsView(settings) });
});

const resolvedOne = async (doc) => (await resolveSlides([doc.toObject ? doc.toObject() : doc]))[0];

/** @route POST /api/v1/top-bar/slides */
export const createSlide = asyncHandler(async (req, res) => {
  await getTopBarSettingsDoc();
  const last = await TopBarSlide.findOne().sort({ order: -1 }).select('order').lean();
  const slide = await TopBarSlide.create({ ...pick(req.body), order: (last?.order ?? -1) + 1, createdBy: req.user._id });
  recordAdminActivity(req, { tab: 'promotions', action: 'create', resourceType: 'topBarSlide', resourceId: slide._id, resourceLabel: slide.titleAr || slide.source });
  sendResponse(res, { statusCode: 201, message: 'Slide created', data: await resolvedOne(slide) });
});

/** @route PUT /api/v1/top-bar/slides/:id */
export const updateSlide = asyncHandler(async (req, res, next) => {
  const slide = await TopBarSlide.findById(req.params.id);
  if (!slide) return next(new ApiError('Slide not found', 404));
  slide.set({ ...pick(req.body), updatedBy: req.user._id });
  await slide.save();
  recordAdminActivity(req, { tab: 'promotions', action: 'update', resourceType: 'topBarSlide', resourceId: slide._id, resourceLabel: slide.titleAr || slide.source });
  sendResponse(res, { message: 'Slide saved', data: await resolvedOne(slide) });
});

/** @route DELETE /api/v1/top-bar/slides/:id */
export const deleteSlide = asyncHandler(async (req, res, next) => {
  const slide = await TopBarSlide.findByIdAndDelete(req.params.id);
  if (!slide) return next(new ApiError('Slide not found', 404));
  recordAdminActivity(req, { tab: 'promotions', action: 'delete', resourceType: 'topBarSlide', resourceId: slide._id, resourceLabel: slide.titleAr || slide.source });
  sendResponse(res, { message: 'Slide deleted', data: null });
});

/** @route PUT /api/v1/top-bar/reorder — body { ids: [...] } in display order */
export const reorderSlides = asyncHandler(async (req, res) => {
  const order = (req.body?.ids ?? []).map(String);
  await TopBarSlide.bulkWrite(order.map((id, index) => ({ updateOne: { filter: { _id: id }, update: { $set: { order: index } } } })));
  sendResponse(res, { message: 'Order saved', data: null });
});

/** @route GET /api/v1/top-bar/links?source=promotion|offer|coupon — which items already have a slide */
export const getLinkedRefs = asyncHandler(async (req, res) => {
  const filter = req.query.source ? { source: req.query.source } : { source: { $in: ['promotion', 'offer', 'coupon'] } };
  const rows = await TopBarSlide.find(filter).select('source ref isActive').lean();
  sendResponse(res, { message: 'Linked items', data: rows.map((r) => ({ source: r.source, ref: String(r.ref), slideId: r._id, isActive: r.isActive })) });
});

/** @route PUT /api/v1/top-bar/links — body { source, ref, show } : the "show in top bar" switches */
export const setLinked = asyncHandler(async (req, res) => {
  await getTopBarSettingsDoc();
  const { source, ref, show } = req.body ?? {};
  const existing = await TopBarSlide.findOne({ source, ref });
  if (show) {
    if (existing) {
      if (!existing.isActive) {
        existing.isActive = true;
        await existing.save();
      }
      return sendResponse(res, { message: 'Shown in the top bar', data: { slideId: existing._id } });
    }
    const last = await TopBarSlide.findOne().sort({ order: -1 }).select('order').lean();
    const slide = await TopBarSlide.create({ source, ref, order: (last?.order ?? -1) + 1, createdBy: req.user._id });
    recordAdminActivity(req, { tab: 'promotions', action: 'create', resourceType: 'topBarSlide', resourceId: slide._id, resourceLabel: source });
    return sendResponse(res, { statusCode: 201, message: 'Shown in the top bar', data: { slideId: slide._id } });
  }
  if (existing) {
    await existing.deleteOne();
    recordAdminActivity(req, { tab: 'promotions', action: 'delete', resourceType: 'topBarSlide', resourceId: existing._id, resourceLabel: source });
  }
  sendResponse(res, { message: 'Removed from the top bar', data: null });
});
