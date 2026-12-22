// src/services/partners/campaigns/home.js — what campaigns add to the partner home and shell.
import logger from '../../../config/logger.js';
import CampaignEntry from '../../../models/CampaignEntry.js';
import Order from '../../../models/Order.js';
import PartnerApplication from '../../../models/PartnerApplication.js';
import PartnerCampaign from '../../../models/PartnerCampaign.js';
import PartnerGift from '../../../models/PartnerGift.js';
import PrBatch from '../../../models/PrBatch.js';
import PrRequest from '../../../models/PrRequest.js';
import Shipment from '../../../models/Shipment.js';
import User from '../../../models/User.js';
import { stockNumbers } from '../../../utils/prOrders.js';
import { demoOrdersByIds } from '../demo.js';
import { deliveredSalesByPartner, monthOf } from '../levels.js';
import { getPartnerSettings } from '../program.js';
import { orderRef, pickLang, same } from '../shared.js';
import { effectiveTabs } from '../view.js';
import { inAudience } from './basics.js';
import { names } from './orders.js';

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
      const { deliveryTodo } = await import('../content/todo.js');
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
      const { deliveryCount } = await import('../content/todo.js');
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


/** `partnerRef` of the contract for many partners: Map(id → ref). */
export const partnerRefs = async (ids) => {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (!unique.length) return new Map();
  const settings = await getPartnerSettings();
  const month = monthOf();
  const { commitmentMany } = await import('../content/delivery.js');
  const { ownPostsMany } = await import('../content/challengeMetric.js');
  const [users, apps, sales, commitments, ownPosts] = await Promise.all([
    User.find({ _id: { $in: unique } }).select('name referralCode partner.tier partner.instagram').lean(),
    PartnerApplication.find({ user: { $in: unique }, status: 'approved' }).sort({ createdAt: -1 }).select('user instagram').lean(),
    deliveredSalesByPartner(month.start, month.end, unique),
    commitmentMany(unique),
    ownPostsMany(unique),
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
          ownPosts: ownPosts.get(String(u._id)) ?? 0,
        },
      ];
    })
  );
};

/** `{ _id, orderRef, status, trackingNo, deliveredAt }` per order id. */
export const orderBriefs = async (ids) => {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (!unique.length) return new Map();
  const [orders, shipments, samples] = await Promise.all([
    Order.find({ _id: { $in: unique } }).select('orderStatus deliveredAt').lean(),
    Shipment.find({ order: { $in: unique } }).select('order trackingNumber').lean(),
    demoOrdersByIds(unique),
  ]);
  return new Map(
    [...orders, ...samples].map((o) => [
      String(o._id),
      { _id: o._id, orderRef: orderRef(o._id), status: o.orderStatus, trackingNo: shipments.find((s) => same(s.order, o._id))?.trackingNumber ?? o.trackingNumber ?? null, deliveredAt: o.deliveredAt ?? null },
    ])
  );
};

export { stockNumbers };
