// src/services/partners/campaigns/basics.js — who sees what, product helpers and counts.
import logger from '../../../config/logger.js';
import CampaignEntry from '../../../models/CampaignEntry.js';
import Product from '../../../models/Product.js';
import User from '../../../models/User.js';
import { contactEmail } from '../access.js';
import { sortedTiers, tierIndex } from '../levels.js';
import { notifyPartner } from '../notify.js';
import { isPartner } from '../program.js';
import { oid, pickLang, same } from '../shared.js';
import { effectiveTabs } from '../view.js';

export const langOf = (user, query) => (query?.lang === 'en' || query?.lang === 'ar' ? query.lang : user?.partner?.locale === 'en' ? 'en' : 'ar');

// ── Telling a partner ──

/** Bell + email in the partner's language. `mail` is an object or (locale) => object; none = bell only. Never throws. */
export const tell = async (partnerId, type, { params = {}, mail = null, ignorePrefs = false } = {}) => {
  try {
    const user = await User.findById(partnerId).select('name email partner.locale partner.emailPrefs partner.contactEmail').lean();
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

export const productName = (p, lang) => pickLang(lang, p?.nameAr, p?.nameEn || p?.name);
export const productImage = (p) => p?.images?.[0] ?? null;

/** Map(id → product) with the fields cards and admin lists need. */
export const loadProducts = async (ids) => {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (!unique.length) return new Map();
  const rows = await Product.find({ _id: { $in: unique } }).select('nameAr nameEn name images price stock isActive description descriptionAr').lean();
  // Older products only have `name` (English): fill both names so every card shows one.
  return new Map(rows.map((p) => [String(p._id), { ...p, nameEn: p.nameEn || p.name || p.nameAr || '', nameAr: p.nameAr || p.nameEn || p.name || '' }]));
};

/** `productRef` of the contract. `left` = Map from stockNumbers; `prLeft` = units the store can still give. */
export const productRef = (p, left) =>
  p
    ? { _id: p._id, nameAr: p.nameAr || p.nameEn || p.name || '', nameEn: p.nameEn || p.name || '', image: productImage(p), price: p.price, stock: p.stock, prLeft: Math.max(0, (p.stock ?? 0) + (left?.get(String(p._id))?.left ?? 0)) }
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
