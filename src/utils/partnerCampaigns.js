// src/utils/partnerCampaigns.js
//
// Phase 4 logic shared by the admin and partner controllers and the hourly job: who sees what,
// the partner cards, the boost commission, sales campaigns, sending results, the hourly steps.
// Contract: docs/partners-hub/plans/phase4-api.md
import mongoose from 'mongoose';
import CampaignEntry from '../models/CampaignEntry.js';
import CommissionTransaction from '../models/CommissionTransaction.js';
import Order from '../models/Order.js';
import PartnerCampaign from '../models/PartnerCampaign.js';
import PartnerApplication from '../models/PartnerApplication.js';
import PartnerGift from '../models/PartnerGift.js';
import Shipment from '../models/Shipment.js';
import PrBatch from '../models/PrBatch.js';
import PrRequest from '../models/PrRequest.js';
import Product from '../models/Product.js';
import User from '../models/User.js';
import logger from '../config/logger.js';
import ApiError from './apiError.js';
import { notifyPartner } from './notifyPartner.js';
import { contactEmail } from './partnerAccess.js';
import { deliveredSalesByPartner, monthOf, sortedTiers, tierIndex } from './partnerLevels.js';
import { effectiveTabs } from './partnerView.js';
import { DELIVERED, baseRateFor, commissionBase, getPartnerSettings, isPartner, roundMoney } from './partners.js';
import { assertPrStock, cancelPrOrder, createPrOrder, hasShipped, stockNumbers } from './prOrders.js';

export const DAY = 24 * 60 * 60 * 1000;
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const same = (a, b) => String(a) === String(b);
const pickLang = (lang, ar, en) => (lang === 'en' ? en || ar : ar || en);
export const langOf = (user, query) => (query?.lang === 'en' || query?.lang === 'ar' ? query.lang : user?.partner?.locale === 'en' ? 'en' : 'ar');

// ── Telling a partner ──

/** Bell + email in the partner's language. `mail` is an object or (locale) => object; none = bell only. Never throws. */
export const tell = async (partnerId, type, { params = {}, mail = null, ignorePrefs = false } = {}) => {
  try {
    const user = await User.findById(partnerId).select('name email partner.locale partner.emailPrefs').lean();
    if (!user) return false;
    const locale = user.partner?.locale === 'en' ? 'en' : 'ar';
    const to = await contactEmail(user);
    const values = mail ? { locale, name: user.name, ...(typeof mail === 'function' ? mail(locale) : mail) } : {};
    return await notifyPartner(type, { userId: partnerId, to, prefs: ignorePrefs ? undefined : user.partner?.emailPrefs, params, mail: values });
  } catch (error) {
    logger.error(`Partner notice "${type}" failed: ${error.message}`);
    return false;
  }
};

// ── Who sees what ──

/** Is this partner in the campaign's audience? */
export const inAudience = (campaign, user, settings) => {
  if (campaign.audience === 'some') return (campaign.partners ?? []).some((id) => same(id._id ?? id, user._id));
  if (campaign.audience === 'minTier') {
    const tiers = sortedTiers(settings);
    return tierIndex(tiers, user.partner?.tier) >= tierIndex(tiers, campaign.minTier);
  }
  return true;
};

/** The partner may take part now: active, audience, and the right tab (campaigns, or pr for batches). */
export const mayApply = (user, settings, { audience = null, tab = 'campaigns' } = {}) => {
  if (!isPartner(user)) return false;
  if (!effectiveTabs(user, settings)[tab]) return false;
  return audience ? inAudience(audience, user, settings) : true;
};

// ── Product helpers ──

const productName = (p, lang) => pickLang(lang, p?.nameAr, p?.nameEn || p?.name);
const productImage = (p) => p?.images?.[0] ?? null;

/** Map(id → product) with the fields cards and admin lists need. */
export const loadProducts = async (ids) => {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (!unique.length) return new Map();
  const rows = await Product.find({ _id: { $in: unique } }).select('nameAr nameEn name images price stock isActive description descriptionAr').lean();
  // Older products only have `name` (English): fill both names so every card shows one.
  return new Map(rows.map((p) => [String(p._id), { ...p, nameEn: p.nameEn || p.name || p.nameAr || '', nameAr: p.nameAr || p.nameEn || p.name || '' }]));
};

/** `productRef` of the contract. `left` = Map from stockNumbers. */
export const productRef = (p, left) =>
  p
    ? { _id: p._id, nameAr: p.nameAr || p.nameEn || p.name || '', nameEn: p.nameEn || p.name || '', image: productImage(p), price: p.price, stock: p.stock, prLeft: Math.max(0, left?.get(String(p._id))?.left ?? 0) }
    : null;

// ── Counts ──

const entryCounts = async (campaignIds) => {
  const rows = await CampaignEntry.aggregate([
    { $match: { campaign: { $in: campaignIds.map(oid) } } },
    { $group: { _id: { c: '$campaign', s: '$status', d: '$decision' }, n: { $sum: 1 } } },
  ]);
  const out = new Map(campaignIds.map((id) => [String(id), { applied: 0, accepted: 0, declined: 0, undecided: 0, invited: 0 }]));
  for (const r of rows) {
    const c = out.get(String(r._id.c));
    const { s, d } = r._id;
    if (s === 'invited') c.invited += r.n;
    else if (['applied', 'accepted', 'declined', 'done'].includes(s)) {
      c.applied += r.n;
      if (s === 'accepted' || s === 'done' || (s === 'applied' && d === 'accepted')) c.accepted += r.n;
      else if (s === 'declined' || (s === 'applied' && d === 'declined')) c.declined += r.n;
      else c.undecided += r.n;
    }
  }
  return out;
};
export const campaignCounts = async (ids) => entryCounts(ids);

/** Entries that hold a place: accepted, done, unanswered invitations. */
export const placesTaken = async (campaignId) =>
  CampaignEntry.countDocuments({ campaign: campaignId, status: { $in: ['accepted', 'done', 'invited'] } });

// ── Cards (what the partner sees) ──

const daysLeft = (date, now = new Date()) => (date ? Math.max(0, Math.ceil((+new Date(date) - +now) / DAY)) : null);

const cardState = (status) => (status === 'running' ? 'running' : status === 'closed' ? 'closed' : 'open');

/**
 * `campaignCard` for a campaign. ctx: { lang, products (Map), entry, taken, settings, user, money }.
 * `money: false` leaves the cash out (admin preview for a limited admin).
 */
export const campaignCard = (c, { lang = 'ar', products, entry = null, taken = 0, settings = null, user = null, money = true } = {}) => {
  const now = new Date();
  const isBoost = c.kind === 'boost';
  const baseRate = isBoost && user && settings ? baseRateFor(user, settings) : null;
  return {
    _id: c._id,
    type: 'campaign',
    kind: c.kind,
    title: pickLang(lang, c.titleAr, c.titleEn),
    desc: pickLang(lang, c.descAr, c.descEn),
    titleAr: c.titleAr,
    titleEn: c.titleEn,
    descAr: c.descAr,
    descEn: c.descEn,
    coverImage: c.coverImage ?? null,
    reward: {
      ...(money ? { cash: c.reward?.cash ?? 0 } : {}),
      bundle: (c.reward?.bundle ?? []).map((b) => ({ name: productName(products?.get(String(b.product)), lang), image: productImage(products?.get(String(b.product))), qty: b.qty })),
      productChoice: 0,
    },
    places: c.places ?? null,
    placesLeft: c.places ? Math.max(0, c.places - taken) : null,
    applyUntil: c.applyUntil ?? null,
    daysLeft: daysLeft(c.applyUntil, now),
    resultAt: c.resultAt ?? null,
    shipAt: c.shipAt ?? null,
    boost: isBoost
      ? {
          extraRate: c.boost.extraRate,
          products: (c.boost.products ?? []).map((id) => ({ name: productName(products?.get(String(id)), lang), image: productImage(products?.get(String(id))) })),
          baseRate,
          rate: baseRate == null ? null : roundMoney(baseRate + c.boost.extraRate),
        }
      : null,
    state: cardState(c.status),
    mine: entry ? { _id: entry._id, status: entry.status, source: entry.source } : null,
    invite: entry?.status === 'invited' ? { message: entry.invite?.message ?? '', reservedUntil: entry.invite?.reservedUntil ?? null } : null,
  };
};

/** `campaignCard` for a PR batch. */
export const batchCard = (b, { lang = 'ar', request = null, taken = 0 } = {}) => {
  const now = new Date();
  const units = b.products.reduce((n, l) => n + l.units, 0);
  return {
    _id: b._id,
    type: 'batch',
    kind: 'product',
    number: b.number,
    title: pickLang(lang, b.titleAr, b.titleEn),
    desc: pickLang(lang, b.descAr, b.descEn),
    titleAr: b.titleAr,
    titleEn: b.titleEn,
    descAr: b.descAr,
    descEn: b.descEn,
    coverImage: b.coverImage ?? null,
    reward: { cash: 0, bundle: [], productChoice: b.products.filter((l) => l.units > 0).length },
    places: units,
    placesLeft: Math.max(0, units - taken),
    applyUntil: b.closesAt ?? null,
    daysLeft: daysLeft(b.closesAt, now),
    resultAt: b.resultAt ?? null,
    shipAt: b.shipAt ?? null,
    boost: null,
    state: cardState(b.status === 'sent' || b.status === 'done' ? 'running' : b.status),
    mine: request ? { _id: request._id, status: request.status, source: request.source } : null,
    invite: request?.status === 'invited' ? { message: request.invite?.message ?? '', reservedUntil: request.invite?.reservedUntil ?? null } : null,
  };
};

// ── Boost commission ──

/**
 * Boosted lines of an order. Returns null, or { lines, amount, campaignBoost, usage: Map(campaignId → extra EGP) }.
 * The commission base is split by line (line total minus its share of the discount); a line in a
 * running boost campaign that covers this partner gets `rate + extraRate` (the highest extra wins).
 * An extra that would pass the campaign budget is cut to what is left.
 */
export const boostFor = async (order, ownerId, owner, settings, rate) => {
  const at = order.createdAt ?? new Date();
  const productIds = [...new Set(order.items.map((i) => String(i.product)))];
  const campaigns = await PartnerCampaign.find({
    kind: 'boost',
    status: 'running',
    'boost.products': { $in: productIds.map(oid) },
    $and: [{ $or: [{ startsAt: null }, { startsAt: { $lte: at } }] }, { $or: [{ endsAt: null }, { endsAt: { $gt: at } }] }],
  }).lean();
  const mine = campaigns.filter((c) => inAudience(c, { _id: ownerId, partner: owner.partner }, settings));
  if (!mine.length) return null;

  const best = new Map();
  for (const c of mine) {
    for (const pid of c.boost.products) {
      if (!productIds.includes(String(pid))) continue;
      const cur = best.get(String(pid));
      if (!cur || c.boost.extraRate > cur.extra) best.set(String(pid), { extra: c.boost.extraRate, campaign: c });
    }
  }

  const gross = order.items.reduce((n, i) => n + i.price * i.quantity, 0);
  const discount = order.discountAmount || 0;
  const lines = order.items.map((i) => {
    const total = i.price * i.quantity;
    const share = gross > 0 ? (discount * total) / gross : 0;
    return { product: i.product, base: roundMoney(Math.max(0, total - share)), rate, campaign: null, extra: best.get(String(i.product)) };
  });

  // Budget: cut each campaign's extra to what is left of it.
  const wanted = new Map();
  for (const l of lines) if (l.extra) wanted.set(String(l.extra.campaign._id), (wanted.get(String(l.extra.campaign._id)) || 0) + (l.base * l.extra.extra) / 100);
  const factor = new Map();
  for (const [id, amount] of wanted) {
    const c = mine.find((x) => same(x._id, id));
    const budget = c.boost.budget;
    const left = budget == null ? Infinity : Math.max(0, budget - (c.boost.used || 0));
    factor.set(id, amount > 0 ? Math.min(1, left / amount) : 0);
  }
  const usage = new Map();
  let boosted = null;
  const out = lines.map((l) => {
    if (!l.extra) return { product: l.product, base: l.base, rate: l.rate, campaign: null };
    const id = String(l.extra.campaign._id);
    const extraRate = roundMoney(l.extra.extra * (factor.get(id) ?? 0));
    if (extraRate <= 0) return { product: l.product, base: l.base, rate: l.rate, campaign: null };
    usage.set(id, (usage.get(id) || 0) + (l.base * extraRate) / 100);
    boosted = boosted || l.extra.campaign._id;
    return { product: l.product, base: l.base, rate: roundMoney(l.rate + extraRate), campaign: l.extra.campaign._id };
  });
  if (!boosted) return null;
  return {
    lines: out,
    amount: roundMoney(out.reduce((n, l) => n + (l.base * l.rate) / 100, 0)),
    campaignBoost: boosted,
    usage: new Map([...usage].map(([id, extra]) => [id, roundMoney(extra)])),
  };
};

/** Add (or take back, with a negative sign) the extra commission to each campaign; a used-up budget ends the campaign. */
export const addBoostUsage = async (usage, sign = 1) => {
  for (const [id, extra] of usage) {
    const c = await PartnerCampaign.findOneAndUpdate({ _id: id, kind: 'boost' }, { $inc: { 'boost.used': sign * extra } }, { returnDocument: 'after' });
    if (!c) continue;
    if (c.boost.used < 0) await PartnerCampaign.updateOne({ _id: id }, { $set: { 'boost.used': 0 } });
    if (sign > 0) await finishBoostIfSpent(c);
  }
};

const finishBoostIfSpent = async (c) => {
  if (c.status === 'running' && c.boost.budget != null && c.boost.used >= c.boost.budget) {
    await PartnerCampaign.updateOne({ _id: c._id, status: 'running' }, { $set: { status: 'done', doneAt: new Date() } });
  }
};

/** Extra EGP of a commission row that came from boost lines, by campaign (for taking it back). */
export const boostUsageOfRow = (row) => {
  const usage = new Map();
  for (const l of row.lines ?? []) {
    if (!l.campaign) continue;
    const extra = ((l.rate - row.rate) * l.base) / 100;
    if (extra > 0) usage.set(String(l.campaign), (usage.get(String(l.campaign)) || 0) + extra);
  }
  return usage;
};

// ── Sales campaigns ──

export const salesWindow = (campaign, at = new Date()) => {
  let start = new Date(at);
  if (campaign.startsAt && +new Date(campaign.startsAt) > +start) start = new Date(campaign.startsAt);
  let end = new Date(+start + (campaign.sales?.days || 1) * DAY);
  if (campaign.endsAt && +new Date(campaign.endsAt) < +end) end = new Date(campaign.endsAt);
  return { windowStart: start, windowEnd: end };
};

const salesValue = async (partnerId, campaign, start, end, settings) => {
  const match = { pr: null, couponOwner: oid(partnerId), createdAt: { $gte: start, $lt: end }, orderStatus: { $in: DELIVERED } };
  if (!settings.partnerSelfCommission) match.user = { $ne: oid(partnerId) };
  const orders = await Order.find(match).select('subtotal discountAmount').lean();
  return roundMoney(campaign.sales.metric === 'sales' ? orders.reduce((n, o) => n + commissionBase(o), 0) : orders.length);
};

/** The cash row of an entry (content approved, sales target reached). Creates it once; brings a reversed one back. */
export const payEntry = async (entry, campaign) => {
  const cash = campaign.reward?.cash ?? 0;
  let row = null;
  if (cash > 0) {
    row = await CommissionTransaction.findOne({ entry: entry._id });
    if (row) {
      if (row.status === 'reversed') {
        row.status = 'available';
        row.reversedAt = null;
        row.availableAt = new Date();
        row.amount = cash;
        await row.save();
      }
    } else {
      try {
        row = await CommissionTransaction.create({ partner: entry.partner, kind: 'campaign', amount: roundMoney(cash), status: 'available', availableAt: new Date(), campaign: campaign._id, entry: entry._id });
      } catch (error) {
        if (error?.code !== 11000) throw error;
        row = await CommissionTransaction.findOne({ entry: entry._id });
      }
    }
  }
  entry.status = 'done';
  entry.doneAt = entry.doneAt ?? new Date();
  entry.award = row?._id ?? null;
  await entry.save();
  if (row) await tell(entry.partner, 'campaignPaid', { params: { campaignId: String(campaign._id), titleAr: campaign.titleAr, titleEn: campaign.titleEn, amount: cash } });
  return row;
};

/** Count one accepted entry of a sales campaign; pays when the target is reached, takes it back when it drops. */
export const checkSalesEntry = async (entry, campaign, settings) => {
  if (campaign.kind !== 'sales' || !entry.sales?.windowStart) return;
  const now = new Date();
  const value = await salesValue(entry.partner, campaign, entry.sales.windowStart, entry.sales.windowEnd, settings);
  entry.sales.value = value;
  if (value >= campaign.sales.target && !entry.sales.reached) {
    entry.sales.reached = true;
    entry.sales.reachedAt = now;
    await entry.save();
    await payEntry(entry, campaign);
    return;
  }
  if (value < campaign.sales.target && entry.sales.reached && now < entry.sales.windowEnd) {
    entry.sales.reached = false;
    entry.sales.reachedAt = null;
    entry.status = 'accepted';
    entry.doneAt = null;
    if (entry.award) await CommissionTransaction.updateOne({ _id: entry.award, status: { $ne: 'reversed' } }, { $set: { status: 'reversed', reversedAt: new Date(), note: 'Sales target no longer reached' } });
  }
  await entry.save();
};

export const recheckSalesFor = async (partnerId) => {
  try {
    const settings = await getPartnerSettings();
    const entries = await CampaignEntry.find({ partner: partnerId, status: { $in: ['accepted', 'done'] }, 'sales.windowStart': { $ne: null } });
    for (const entry of entries) {
      const campaign = await PartnerCampaign.findOne({ _id: entry.campaign, kind: 'sales', status: { $in: ['running', 'done'] } }).lean();
      if (campaign) await checkSalesEntry(entry, campaign, settings);
    }
  } catch (error) {
    logger.error(`Sales campaign recount failed for ${partnerId}: ${error.message}`);
  }
};

/** An order changed state: recount the sales campaigns of the partner whose code it used. */
export const onOrderChanged = async (orderId) => {
  const order = await Order.findById(orderId).select('couponOwner').lean();
  if (order?.couponOwner) await recheckSalesFor(order.couponOwner);
};

// ── Orders of an accepted entry / request / gift ──

const names = async (items, lang) => {
  const map = await loadProducts(items.map((i) => i.product));
  return items.map((i) => productName(map.get(String(i.product)), lang));
};

/** Create the bundle order of an accepted entry, or mark it as waiting for an address. Returns the order or null. */
export const placeEntryOrder = async (entry, campaign, { by = null, quiet = false } = {}) => {
  const bundle = campaign.reward?.bundle ?? [];
  if (!bundle.length || entry.order) return null;
  try {
    const order = await createPrOrder({ partnerId: entry.partner, items: bundle.map((b) => ({ product: b.product, qty: b.qty })), pr: { kind: 'campaign', ref: campaign._id }, by });
    entry.order = order._id;
    entry.needsAddress = false;
    await entry.save();
    return order;
  } catch (error) {
    if (error.code !== 'ADDRESS_NEEDED') throw error;
    entry.needsAddress = true;
    await entry.save();
    if (!quiet) await tell(entry.partner, 'addressNeeded', { params: { campaignId: String(campaign._id), titleAr: campaign.titleAr, titleEn: campaign.titleEn }, mail: (l) => ({ title: pickLang(l, campaign.titleAr, campaign.titleEn) }) });
    return null;
  }
};

/** Same for an accepted PR request (one unit of the chosen product). */
export const placeRequestOrder = async (request, batch, { by = null, quiet = false } = {}) => {
  if (request.order || !request.product) return null;
  try {
    const order = await createPrOrder({ partnerId: request.partner, items: [{ product: request.product, qty: 1 }], pr: { kind: 'batch', ref: batch._id }, by });
    request.order = order._id;
    request.needsAddress = false;
    await request.save();
    return order;
  } catch (error) {
    if (error.code !== 'ADDRESS_NEEDED') throw error;
    request.needsAddress = true;
    await request.save();
    if (!quiet) await tell(request.partner, 'addressNeeded', { params: { batchId: String(batch._id), number: batch.number, titleAr: batch.titleAr, titleEn: batch.titleEn }, mail: (l) => ({ title: pickLang(l, batch.titleAr, batch.titleEn) }) });
    return null;
  }
};

/** The partner saved an address: create every order that was waiting for it. Returns how many. */
export const fulfillWaiting = async (partnerId) => {
  let created = 0;
  const entries = await CampaignEntry.find({ partner: partnerId, status: 'accepted', order: null, needsAddress: true });
  for (const entry of entries) {
    const claimed = await CampaignEntry.findOneAndUpdate({ _id: entry._id, order: null, needsAddress: true }, { $set: { needsAddress: false } });
    if (!claimed) continue;
    const campaign = await PartnerCampaign.findById(entry.campaign).lean();
    entry.needsAddress = false;
    if (campaign && (await placeEntryOrder(entry, campaign, { quiet: true }))) created += 1;
  }
  const requests = await PrRequest.find({ partner: partnerId, status: 'accepted', order: null, needsAddress: true });
  for (const request of requests) {
    const claimed = await PrRequest.findOneAndUpdate({ _id: request._id, order: null, needsAddress: true }, { $set: { needsAddress: false } });
    if (!claimed) continue;
    const batch = await PrBatch.findById(request.batch).lean();
    request.needsAddress = false;
    if (batch && (await placeRequestOrder(request, batch, { quiet: true }))) created += 1;
  }
  return created;
};

// ── Opening ──

/** What must be filled before a campaign goes live. Throws 400 INCOMPLETE with the missing fields. */
export const assertReadyToOpen = (c) => {
  const missing = [];
  if (c.kind === 'content' && !c.content?.types?.length) missing.push('content.types');
  if (c.kind === 'sales' && !(c.sales?.target > 0 && c.sales?.days > 0)) missing.push('sales');
  if (c.kind === 'boost') {
    if (!c.boost?.products?.length) missing.push('boost.products');
    if (!(c.boost?.extraRate >= 1)) missing.push('boost.extraRate');
    if (!c.startsAt) missing.push('startsAt');
    if (!c.endsAt) missing.push('endsAt');
  } else {
    if (!c.places) missing.push('places');
    if (c.kind === 'content' && !c.applyUntil) missing.push('applyUntil');
  }
  if (c.startsAt && c.endsAt && +new Date(c.endsAt) <= +new Date(c.startsAt)) missing.push('endsAt');
  if (missing.length) throw new ApiError('Fill the missing fields first', 400, { code: 'INCOMPLETE', details: missing });
};

/** Stock check for a campaign's bundle × places (its own reservation left out). */
export const assertBundleStock = (c) =>
  assertPrStock(
    (c.reward?.bundle ?? []).map((b) => ({ product: b.product, qty: b.qty * (c.places || 0) })),
    { exclude: { kind: 'campaign', ref: c._id } }
  );

/** The campaign just opened: tell the partners it is for. Never throws. */
export const notifyOpened = async (campaign) => {
  try {
    const settings = await getPartnerSettings();
    const products = await loadProducts(campaign.reward?.bundle?.map((b) => b.product) ?? []);
    const partners = await User.find({ 'partner.isPartner': true }).select('name email partner').lean();
    for (const u of partners) {
      if (!inAudience(campaign, u, settings) || !effectiveTabs(u, settings).campaigns) continue;
      const remind = Boolean(u.partner?.remind?.campaigns);
      if (!remind && u.partner?.emailPrefs?.campaigns === false) continue;
      await tell(u._id, 'campaignNew', {
        ignorePrefs: remind,
        params: { campaignId: String(campaign._id), kind: campaign.kind, titleAr: campaign.titleAr, titleEn: campaign.titleEn },
        mail: (l) => ({
          title: pickLang(l, campaign.titleAr, campaign.titleEn),
          cash: campaign.reward?.cash ?? 0,
          bundle: (campaign.reward?.bundle ?? []).map((b) => productName(products.get(String(b.product)), l)),
          until: campaign.applyUntil ?? null,
          boost: campaign.kind === 'boost' ? campaign.boost.extraRate : null,
        }),
      });
      if (remind) await User.updateOne({ _id: u._id }, { $set: { 'partner.remind.campaigns': null } }, { timestamps: false });
    }
  } catch (error) {
    logger.error(`Campaign opened notice failed: ${error.message}`);
  }
};

/** A PR batch just opened: bell for everyone with the PR tab, email for those who asked to be reminded. */
export const notifyBatchOpened = async (batch) => {
  try {
    const settings = await getPartnerSettings();
    const partners = await User.find({ 'partner.isPartner': true }).select('name email partner').lean();
    for (const u of partners) {
      if (!effectiveTabs(u, settings).pr) continue;
      const remind = Boolean(u.partner?.remind?.batch);
      await tell(u._id, 'batchOpen', {
        params: { batchId: String(batch._id), number: batch.number, titleAr: batch.titleAr, titleEn: batch.titleEn },
        mail: remind ? (l) => ({ title: pickLang(l, batch.titleAr, batch.titleEn), until: batch.closesAt ?? null }) : null,
      });
      if (remind) await User.updateOne({ _id: u._id }, { $set: { 'partner.remind.batch': null } }, { timestamps: false });
    }
  } catch (error) {
    logger.error(`Batch opened notice failed: ${error.message}`);
  }
};

// ── Results ──

const campaignParams = (c) => ({ campaignId: String(c._id), kind: c.kind, titleAr: c.titleAr, titleEn: c.titleEn });
const batchParams = (b) => ({ batchId: String(b._id), number: b.number, titleAr: b.titleAr, titleEn: b.titleEn });
export { campaignParams, batchParams };

/** Phase 5: accepted tasks get their `delivery` right away (never blocks the results). */
const giveDeliveries = async (partnerIds) => {
  try {
    const { backfillDeliveries } = await import('../services/partnerContent/delivery.js');
    for (const id of partnerIds) await backfillDeliveries({ partnerId: id });
  } catch (error) {
    logger.error(`Giving deliveries failed: ${error.message}`);
  }
};

/** Send every decision of a campaign at once. dryRun only counts. Throws 409 UNDECIDED. */
export const sendCampaignResults = async (campaign, { dryRun = false, by = null } = {}) => {
  const applied = await CampaignEntry.find({ campaign: campaign._id, status: 'applied' });
  const undecided = applied.filter((e) => !e.decision);
  if (undecided.length) throw new ApiError('Some applications have no decision yet', 409, { code: 'UNDECIDED', details: { count: undecided.length } });
  const accepted = applied.filter((e) => e.decision === 'accepted');
  const declined = applied.filter((e) => e.decision === 'declined');
  const hasBundle = (campaign.reward?.bundle ?? []).length > 0;
  const summary = { accepted: accepted.length, declined: declined.length, notified: applied.length, orders: 0, waitingAddress: 0 };
  if (dryRun) {
    if (hasBundle) {
      const withAddress = await User.countDocuments({ _id: { $in: accepted.map((e) => e.partner) }, 'partner.prAddress.addressLine': { $exists: true, $ne: '' } });
      summary.orders = withAddress;
      summary.waitingAddress = accepted.length - withAddress;
    }
    return summary;
  }
  const now = new Date();
  for (const entry of applied) {
    entry.resultSentAt = now;
    if (entry.decision === 'accepted') {
      entry.status = 'accepted';
      entry.acceptedAt = now;
      if (campaign.kind === 'sales') entry.sales = { value: 0, reached: false, reachedAt: null, ...salesWindow(campaign, now) };
      await entry.save();
      if (hasBundle) {
        const order = await placeEntryOrder(entry, campaign, { by });
        if (order) summary.orders += 1;
        else summary.waitingAddress += 1;
      }
    } else {
      entry.status = 'declined';
      await entry.save();
    }
    await tell(entry.partner, 'campaignResult', {
      params: { ...campaignParams(campaign), result: entry.decision, reason: entry.decision === 'declined' ? entry.reason : '' },
      mail: (l) => ({ title: pickLang(l, campaign.titleAr, campaign.titleEn), result: entry.decision, reason: entry.reason }),
    });
  }
  await PartnerCampaign.updateOne({ _id: campaign._id }, { $set: { status: 'running', resultSentAt: now } });
  await giveDeliveries(accepted.map((e) => e.partner));
  return summary;
};

/** Requests that moved on ("next") go into the next batch. Returns { moved, movedTo }. */
export const moveNextRequests = async () => {
  let moved = 0;
  let movedTo = null;
  const olds = await PrRequest.find({ status: 'next' }).lean();
  const cache = new Map();
  for (const old of olds) {
    const key = String(old.batch);
    if (!cache.has(key)) {
      const oldBatch = await PrBatch.findById(old.batch).select('number').lean();
      const target = oldBatch ? await PrBatch.findOne({ number: { $gt: oldBatch.number }, status: { $in: ['draft', 'open', 'closed'] } }).sort({ number: 1 }).lean() : null;
      cache.set(key, target);
    }
    const target = cache.get(key);
    if (!target) continue;
    if (await PrRequest.exists({ batch: target._id, partner: old.partner })) continue;
    const offered = target.products.some((l) => l.units > 0 && same(l.product, old.product));
    try {
      await PrRequest.create({
        batch: target._id,
        partner: old.partner,
        source: 'moved',
        status: 'applied',
        product: offered ? old.product : null,
        format: old.format,
        idea: old.idea,
        adsConsent: old.adsConsent,
        rating: old.rating,
        note: old.note,
        movedFrom: old.batch,
      });
      moved += 1;
      movedTo = target.number;
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
  }
  return { moved, movedTo };
};

/** Send every decision of a batch at once. dryRun only counts. Throws 409 UNDECIDED. */
export const sendBatchResults = async (batch, { dryRun = false, by = null } = {}) => {
  const applied = await PrRequest.find({ batch: batch._id, status: 'applied' });
  const undecided = applied.filter((r) => !r.decision);
  if (undecided.length) throw new ApiError('Some requests have no decision yet', 409, { code: 'UNDECIDED', details: { count: undecided.length } });
  const accepted = applied.filter((r) => r.decision === 'accepted');
  const noProduct = accepted.filter((r) => !r.product);
  if (noProduct.length) throw new ApiError('Choose a product for the accepted requests', 409, { code: 'PRODUCT_REQUIRED', details: { count: noProduct.length } });
  const next = applied.filter((r) => r.decision === 'next');
  const declined = applied.filter((r) => r.decision === 'declined');
  const summary = { accepted: accepted.length, next: next.length, declined: declined.length, orders: 0, waitingAddress: 0, movedTo: null };
  if (dryRun) {
    const withAddress = await User.countDocuments({ _id: { $in: accepted.map((r) => r.partner) }, 'partner.prAddress.addressLine': { $exists: true, $ne: '' } });
    summary.orders = withAddress;
    summary.waitingAddress = accepted.length - withAddress;
    const newer = await PrBatch.findOne({ number: { $gt: batch.number }, status: { $in: ['draft', 'open', 'closed'] } }).select('number').lean();
    summary.movedTo = next.length && newer ? newer.number : null;
    return summary;
  }
  const now = new Date();
  for (const request of applied) {
    request.resultSentAt = now;
    if (request.decision === 'accepted') {
      request.status = 'accepted';
      request.acceptedAt = now;
      await request.save();
      const order = await placeRequestOrder(request, batch, { by });
      if (order) summary.orders += 1;
      else summary.waitingAddress += 1;
    } else {
      request.status = request.decision === 'next' ? 'next' : 'declined';
      await request.save();
    }
    await tell(request.partner, 'batchResult', {
      params: { ...batchParams(batch), result: request.decision, reason: request.decision === 'declined' ? request.reason : '' },
      mail: (l) => ({ title: pickLang(l, batch.titleAr, batch.titleEn), result: request.decision, reason: request.reason }),
    });
  }
  await PrBatch.updateOne({ _id: batch._id }, { $set: { status: 'sent', sentAt: now } });
  await giveDeliveries(accepted.map((r) => r.partner));
  const { movedTo } = await moveNextRequests();
  summary.movedTo = next.length ? movedTo : null;
  return summary;
};

// ── Withdraw (campaign entry or batch request) ──

/**
 * Cancel the PR order of an entry/request that has not shipped. 409 ALREADY_SHIPPED after it left.
 * Returns nothing; the caller changes the status.
 */
export const releaseOrder = async (doc) => {
  if (!doc.order) {
    doc.needsAddress = false;
    return;
  }
  const order = await Order.findById(doc.order).select('orderStatus pr').lean();
  if (order && (await hasShipped(order))) throw new ApiError('The product already shipped', 409, { code: 'ALREADY_SHIPPED' });
  await cancelPrOrder(doc.order);
};

// ── Hourly ──

/** The hourly steps of phase 4. Each step is isolated: one failing does not stop the others. */
export const runCampaignMaintenance = async () => {
  const now = new Date();
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (error) {
      logger.error(`Campaign maintenance "${name}" failed: ${error.message}`);
    }
  };
  const settings = await getPartnerSettings();

  await step('close campaigns', () => PartnerCampaign.updateMany({ status: 'open', kind: { $ne: 'boost' }, applyUntil: { $ne: null, $lte: now } }, { $set: { status: 'closed' } }));
  await step('close batches', () => PrBatch.updateMany({ status: 'open', closesAt: { $ne: null, $lte: now } }, { $set: { status: 'closed', closedAt: now } }));
  await step('expire invitations', async () => {
    await CampaignEntry.updateMany({ status: 'invited', 'invite.reservedUntil': { $ne: null, $lte: now } }, { $set: { status: 'expired' } });
    await PrRequest.updateMany({ status: 'invited', 'invite.reservedUntil': { $ne: null, $lte: now } }, { $set: { status: 'expired' } });
  });
  await step('move requests', () => moveNextRequests());
  await step('sales campaigns', async () => {
    const running = await PartnerCampaign.find({ kind: 'sales', status: 'running' });
    for (const c of running) {
      const entries = await CampaignEntry.find({ campaign: c._id, status: { $in: ['accepted', 'done'] } });
      for (const e of entries) await checkSalesEntry(e, c, settings);
      const latest = entries.reduce((m, e) => Math.max(m, +new Date(e.sales?.windowEnd ?? 0)), 0);
      if (latest <= +now) await PartnerCampaign.updateOne({ _id: c._id, status: 'running' }, { $set: { status: 'done', doneAt: now } });
    }
  });
  await step('content campaigns', async () => {
    const running = await PartnerCampaign.find({ kind: 'content', status: 'running' });
    for (const c of running) {
      const open = await CampaignEntry.countDocuments({ campaign: c._id, status: { $in: ['accepted', 'invited'] } });
      const old = c.resultSentAt && +now - +new Date(c.resultSentAt) > 60 * DAY;
      if (!open || old) await PartnerCampaign.updateOne({ _id: c._id, status: 'running' }, { $set: { status: 'done', doneAt: now } });
    }
  });
  await step('boost campaigns', async () => {
    await PartnerCampaign.updateMany({ kind: 'boost', status: 'running', endsAt: { $ne: null, $lte: now } }, { $set: { status: 'done', doneAt: now } });
    const running = await PartnerCampaign.find({ kind: 'boost', status: 'running', 'boost.budget': { $ne: null } });
    for (const c of running) await finishBoostIfSpent(c);
  });
  await step('finish batches', async () => {
    const sent = await PrBatch.find({ status: 'sent' });
    for (const b of sent) {
      const accepted = await PrRequest.find({ batch: b._id, status: 'accepted' }).select('order receivedAt deliverBy needsAddress').lean();
      const pending = accepted.filter((r) => !(r.receivedAt && r.deliverBy && +new Date(r.deliverBy) <= +now));
      if (!pending.length) await PrBatch.updateOne({ _id: b._id, status: 'sent' }, { $set: { status: 'done', doneAt: now } });
    }
  });
};

// ── Home and shell ──

/** "what is waiting for me": gifts, invitations, orders waiting for an address. */
export const homeExtras = async (user, lang = 'ar') => {
  const now = new Date();
  const todo = [];
  let banner = null;
  const giftList = async () => {
    const gifts = await PartnerGift.find({ partner: user._id, status: 'waiting_address' }).sort({ createdAt: -1 }).lean();
    return Promise.all(gifts.map(async (g) => ({ ref: g._id, list: await names(g.items, lang) })));
  };
  const deliveries = async () => {
    try {
      const { deliveryTodo } = await import('../services/partnerContent/todo.js');
      return await deliveryTodo(user, lang);
    } catch (error) {
      logger.error(`Delivery todo failed: ${error.message}`);
      return [];
    }
  };
  const [gifts, deliverTodo, entries, requests, waitingEntries, waitingRequests] = await Promise.all([
    giftList(),
    deliveries(),
    CampaignEntry.find({ partner: user._id, status: 'invited', 'invite.reservedUntil': { $not: { $lte: now } } }).populate('campaign', 'titleAr titleEn').lean(),
    PrRequest.find({ partner: user._id, status: 'invited', 'invite.reservedUntil': { $not: { $lte: now } } }).populate('batch', 'titleAr titleEn').lean(),
    CampaignEntry.find({ partner: user._id, status: 'accepted', needsAddress: true }).populate('campaign', 'titleAr titleEn').lean(),
    PrRequest.find({ partner: user._id, status: 'accepted', needsAddress: true }).populate('batch', 'titleAr titleEn').lean(),
  ]);
  for (const { ref, list } of gifts) {
    todo.push({ kind: 'gift', title: list.join(' + '), ref });
    if (!banner) banner = { kind: 'gift', product: list[0] ?? '' };
  }
  for (const e of entries) todo.push({ kind: 'invite', title: pickLang(lang, e.campaign?.titleAr, e.campaign?.titleEn), ref: e.campaign?._id, type: 'campaign', entry: e._id, until: e.invite?.reservedUntil ?? null });
  for (const r of requests) todo.push({ kind: 'invite', title: pickLang(lang, r.batch?.titleAr, r.batch?.titleEn), ref: r.batch?._id, type: 'batch', entry: r._id, until: r.invite?.reservedUntil ?? null });
  for (const e of waitingEntries) todo.push({ kind: 'address', title: pickLang(lang, e.campaign?.titleAr, e.campaign?.titleEn), ref: e.campaign?._id, type: 'campaign', entry: e._id });
  for (const r of waitingRequests) todo.push({ kind: 'address', title: pickLang(lang, r.batch?.titleAr, r.batch?.titleEn), ref: r.batch?._id, type: 'batch', entry: r._id });
  todo.push(...deliverTodo);
  return { todo, banner };
};

/** Menu badges: { campaigns, products }. */
export const shellCounts = async (user, settings) => {
  const now = new Date();
  const tabs = effectiveTabs(user, settings);
  const live = { $not: { $lte: now } };
  const deliveryBadge = async () => {
    try {
      const { deliveryCount } = await import('../services/partnerContent/todo.js');
      return await deliveryCount(user);
    } catch (error) {
      logger.error(`Delivery count failed: ${error.message}`);
      return 0;
    }
  };
  const [deliveries, invEntries, invRequests, gifts, wEntries, wRequests, entered, openCampaigns, openBatch] = await Promise.all([
    deliveryBadge(),
    CampaignEntry.countDocuments({ partner: user._id, status: 'invited', 'invite.reservedUntil': live }),
    PrRequest.countDocuments({ partner: user._id, status: 'invited', 'invite.reservedUntil': live }),
    PartnerGift.countDocuments({ partner: user._id, status: 'waiting_address' }),
    CampaignEntry.countDocuments({ partner: user._id, status: 'accepted', needsAddress: true }),
    PrRequest.countDocuments({ partner: user._id, status: 'accepted', needsAddress: true }),
    CampaignEntry.find({ partner: user._id }).distinct('campaign'),
    tabs.campaigns ? PartnerCampaign.find({ kind: { $in: ['content', 'sales'] }, status: 'open' }).select('audience minTier partners').lean() : [],
    tabs.pr ? PrBatch.findOne({ status: 'open' }).select('_id').lean() : null,
  ]);
  const enteredSet = new Set(entered.map(String));
  const canApply = openCampaigns.filter((c) => !enteredSet.has(String(c._id)) && inAudience(c, user, settings)).length;
  const batchOpen = openBatch && !(await PrRequest.exists({ batch: openBatch._id, partner: user._id })) ? 1 : 0;
  return { campaigns: invEntries + invRequests + canApply + batchOpen, products: gifts + wEntries + wRequests, deliveries };
};

export const orderRef = (id) => (id ? `OX-${String(id).slice(-5).toUpperCase()}` : null);

/** `partnerRef` of the contract for many partners: Map(id → ref). */
export const partnerRefs = async (ids) => {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (!unique.length) return new Map();
  const settings = await getPartnerSettings();
  const month = monthOf();
  const { commitmentMany } = await import('../services/partnerContent/delivery.js');
  const [users, apps, sales, commitments] = await Promise.all([
    User.find({ _id: { $in: unique } }).select('name referralCode partner.tier partner.instagram').lean(),
    PartnerApplication.find({ user: { $in: unique }, status: 'approved' }).sort({ createdAt: -1 }).select('user instagram').lean(),
    deliveredSalesByPartner(month.start, month.end, unique),
    commitmentMany(unique),
  ]);
  return new Map(
    users.map((u) => {
      const tier = (settings.partnerTiers ?? []).find((t) => t.key === (u.partner?.tier || 'basic'));
      const app = apps.find((a) => same(a.user, u._id));
      return [
        String(u._id),
        {
          _id: u._id,
          name: u.name,
          code: u.referralCode ?? null,
          tier: tier ? { key: tier.key, nameAr: tier.nameAr, nameEn: tier.nameEn } : { key: u.partner?.tier || 'basic', nameAr: '', nameEn: '' },
          monthSales: sales.get(String(u._id)) ?? 0,
          instagram: u.partner?.instagram || app?.instagram || '',
          followers: null,
          commitment: commitments.get(String(u._id)) ?? null,
        },
      ];
    })
  );
};

/** `{ _id, orderRef, status, trackingNo, deliveredAt }` per order id. */
export const orderBriefs = async (ids) => {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (!unique.length) return new Map();
  const [orders, shipments] = await Promise.all([
    Order.find({ _id: { $in: unique } }).select('orderStatus deliveredAt').lean(),
    Shipment.find({ order: { $in: unique } }).select('order trackingNumber').lean(),
  ]);
  return new Map(
    orders.map((o) => [
      String(o._id),
      { _id: o._id, orderRef: orderRef(o._id), status: o.orderStatus, trackingNo: shipments.find((s) => same(s.order, o._id))?.trackingNumber ?? null, deliveredAt: o.deliveredAt ?? null },
    ])
  );
};

export { stockNumbers };
