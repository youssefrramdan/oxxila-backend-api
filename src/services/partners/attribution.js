// src/services/partners/attribution.js
//
// Whose sale is it? The owner of the partner code on the order; without a partner code, the partner whose link the
// buyer opened last, if that was inside the window. Both rules are settings (`partnerAttribution`). The click and its
// time come from our own records (PartnerClick): the browser only says which visitor it is.
import { cleanSource, orderSource } from '../../constants/shareSources.js';
import logger from '../../config/logger.js';
import Coupon from '../../models/Coupon.js';
import LoyaltySettings from '../../models/LoyaltySettings.js';
import PartnerClick from '../../models/PartnerClick.js';
import User from '../../models/User.js';
import { uniquePhones } from '../../utils/phoneNumber.js';
import { DAY, oid } from './shared.js';

export const cleanVisitor = (value) => (typeof value === 'string' && /^[A-Za-z0-9-]{16,40}$/.test(value) ? value : null);

export const attributionRules = (settings) => ({
  /** 0 = links alone never count. */
  windowDays: settings?.partnerAttribution?.windowDays ?? 30,
  winner: settings?.partnerAttribution?.winner ?? 'code',
});

export const isLiveClick = (click, { windowDays }, now = new Date()) => Boolean(click) && windowDays > 0 && +now - +new Date(click.lastAt) <= windowDays * DAY;

/** The rule itself (pure). `codePartner` is an active partner or null; `click` is the buyer's last click or null. */
export const decide = ({ codePartner = null, click = null, rules, now = new Date() }) => {
  const code = codePartner ? String(codePartner) : null;
  const live = isLiveClick(click, rules, now);
  const link = live ? String(click.partner) : null;
  const base = { codePartner: code, linkPartner: link, clickAt: live ? click.lastAt : null, click: live ? click._id : null, windowDays: rules.windowDays };
  if (code && link && code !== link) return rules.winner === 'link' ? { ...base, partner: link, reason: 'link_over_code' } : { ...base, partner: code, reason: 'code_over_link' };
  if (code) return { ...base, partner: code, reason: link ? 'code_and_link' : 'code' };
  if (link) return { ...base, partner: link, reason: 'link' };
  if (click && rules.windowDays > 0) return { ...base, partner: null, reason: 'link_expired', linkPartner: String(click.partner), clickAt: click.lastAt };
  return null;
};

const activePartner = async (id) => (id && (await User.exists({ _id: id, 'partner.isPartner': true })) ? id : null);

const lastClick = async (visitor) => {
  const click = visitor ? await PartnerClick.findOne({ visitor }).sort({ lastAt: -1 }).lean() : null;
  return click && (await activePartner(click.partner)) ? click : null;
};

/** The partner bought it: with their account, or without one but with their own phone. `partner` has phone and phones. */
export const isOwnOrder = (partner, { userId = null, phone = null }) => (userId ? String(userId) === String(partner._id) : uniquePhones([partner.phone, ...(partner.phones ?? [])]).includes(phone));

/**
 * Attribution of an order about to be placed. `ref` is what the browser sent: { visitor, code, via }. Never stops a
 * checkout: if it fails, the order still belongs to the owner of its code (`ownerOfSale`).
 */
export const attributionOf = async ({ couponOwner = null, couponId = null, couponCode = null, ref = null, userId = null, shippingAddress = null }) => {
  try {
    const visitor = cleanVisitor(ref?.visitor);
    if (!couponOwner && !couponId && !visitor) return null;
    const owner = couponOwner ?? (couponId ? (await Coupon.findOne({ _id: couponId, source: 'referral' }).select('owner').lean())?.owner : null);
    const [codePartner, click, settings] = await Promise.all([activePartner(owner), lastClick(visitor), LoyaltySettings.getSingleton()]);
    const done = decide({ codePartner, click, rules: attributionRules(settings) });
    if (!done?.partner) return done;
    // Pages opened before visitors were counted send only the code and source of their link.
    const via = done.partner === done.linkPartner ? cleanSource(click.via) : visitor ? null : orderSource(ref, couponCode);
    const partner = await User.findById(done.partner).select('phone phones').lean();
    return { ...done, via, self: isOwnOrder(partner, { userId, phone: shippingAddress?.phone }) };
  } catch (error) {
    logger.error(`Attribution failed: ${error.message}`);
    return null;
  }
};

/** The visitor of this order bought (for the share of visitors who did). A partner's own order is not a sale. */
export const markOrdered = async (attribution) => {
  if (!attribution?.click || attribution.self || String(attribution.partner) !== String(attribution.linkPartner)) return;
  await PartnerClick.updateOne({ _id: attribution.click, orderedAt: null }, { $set: { orderedAt: new Date() } }).catch((error) => logger.error(`Click not marked as ordered: ${error.message}`));
};

/** The visitor put something in the bag: noted once on their last click, while it can still bring a commission. */
export const markCart = async (value) => {
  const click = await lastClick(cleanVisitor(value));
  if (!click || click.cartAt || !isLiveClick(click, attributionRules(await LoyaltySettings.getSingleton()))) return;
  await PartnerClick.updateOne({ _id: click._id, cartAt: null }, { $set: { cartAt: new Date() } });
};

/** Leaves out what partners bought themselves (challenges and sales campaigns, unless the setting pays on those). */
export const isSelfSale = (order) => (order.attribution ? Boolean(order.attribution.self) : Boolean(order.user) && String(order.user) === String(order.couponOwner));

/** Orders from before attribution was kept belong to the owner of their code. */
export const ownerOfSale = (order) => {
  const owner = order?.attribution ? order.attribution.partner : order?.couponOwner;
  return owner ? String(owner) : null;
};

/** The same rule as a filter on orders. */
export const soldBy = (ids) => ({ $or: [{ 'attribution.partner': { $in: ids.map(oid) } }, { attribution: null, couponOwner: { $in: ids.map(oid) } }] });

/** What `ownerOfSale` and `isSelfSale` read. */
export const SALE_FIELDS = 'user couponOwner attribution.partner attribution.self attribution.reason';
