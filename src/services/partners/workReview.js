// src/services/partners/workReview.js
//
// What the store has promised partners, in one place: campaigns and challenges that wait for approval or run now, with
// their budget, what they already cost and the stock they hold; and the free products sent, their cost and the content
// that was asked for in return.
import CampaignEntry from '../../models/CampaignEntry.js';
import ChallengeAward from '../../models/ChallengeAward.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import Order from '../../models/Order.js';
import OrderCost from '../../models/OrderCost.js';
import PartnerCampaign from '../../models/PartnerCampaign.js';
import PartnerChallenge from '../../models/PartnerChallenge.js';
import PartnerContent from '../../models/PartnerContent.js';
import PrRequest from '../../models/PrRequest.js';
import { prLabels, stockNumbers } from '../../utils/prOrders.js';
import { costsOf } from '../productCosts.js';
import { campaignMax, challengeSpend, isSpent, overBudget } from './budget.js';
import { campaignCounts, loadProducts } from './campaigns/basics.js';
import { partnerRefs } from './campaigns/index.js';
import { requiredText } from './content/delivery.js';
import { demoPartnerIds, realPartners } from './demo.js';
import { roundMoney } from './program.js';
import { orderRef, same } from './shared.js';

const passed = (date, now) => Boolean(date) && +new Date(date) < +now;

/** Is there a limit on everything it gives? Without one the team is warned (`noBudget`) until somebody sets it. */
export const campaignLimited = (c) =>
  c.kind === 'boost' ? c.boost?.budget != null : (!(c.reward?.cash > 0) || c.budget?.cash != null) && (!c.reward?.bundle?.length || c.budget?.units != null);
export const challengeLimited = (c) => ['cash', 'points'].every((type) => !(c.levels ?? []).some((l) => l.rewardType === type) || c.budget?.[type] != null);

/** What needs a decision (pure): keys the page has words and a button for. */
export const campaignWarnings = (c, now = new Date()) => {
  const out = [];
  if (overBudget(c)) out.push('overBudget');
  if (!campaignLimited(c)) out.push('noBudget');
  if (c.status === 'open' && passed(c.applyUntil, now)) out.push('applyPassed');
  if (['open', 'closed'].includes(c.status) && passed(c.resultAt, now)) out.push('resultPassed');
  if (c.kind === 'boost' && c.status === 'running' && !c.endsAt) out.push('noEnd');
  return out;
};

export const challengeWarnings = (c, used, now = new Date()) => {
  const out = [];
  if (isSpent(c, used)) out.push('spent');
  if (!challengeLimited(c)) out.push('noBudget');
  // Daily, weekly and monthly challenges repeat until someone stops them: having no end is how they work.
  if (c.period === 'range' && passed(c.endsAt, now)) out.push('endPassed');
  return out;
};

const person = (u) => (u ? { _id: u._id, name: u.name } : null);
const approvalView = (a) => (a ? { state: a.state, askedBy: person(a.askedBy), askedAt: a.askedAt, by: person(a.by), at: a.at, note: a.note } : null);

/** Campaigns and challenges that wait or run. `cost`: the reader may see product costs. */
export const reviewWork = async ({ cost = false, now = new Date() } = {}) => {
  const people = [{ path: 'approval.askedBy', select: 'name' }, { path: 'approval.by', select: 'name' }];
  const [campaigns, challenges, numbers, real] = await Promise.all([
    PartnerCampaign.find({ status: { $in: ['review', 'scheduled', 'open', 'closed', 'running'] }, demo: { $ne: true } }).populate(people).sort({ createdAt: -1 }).lean(),
    PartnerChallenge.find({ archivedAt: null, demo: { $ne: true }, $or: [{ isActive: true }, { 'approval.state': 'waiting' }] }).populate(people).sort({ createdAt: -1 }).lean(),
    stockNumbers(),
    realPartners(),
  ]);
  const ids = campaigns.map((c) => c._id);
  const challengeIds = challenges.map((c) => c._id);
  const [counts, paid, spend, paidAwards] = await Promise.all([
    campaignCounts(ids),
    CommissionTransaction.aggregate([{ $match: { ...real, campaign: { $in: ids }, status: { $in: ['pending', 'holding', 'available'] } } }, { $group: { _id: '$campaign', amount: { $sum: '$amount' } } }]),
    challengeSpend(challengeIds),
    ChallengeAward.aggregate([{ $match: { ...real, challenge: { $in: challengeIds }, status: 'confirmed', rewardType: 'cash' } }, { $group: { _id: '$challenge', amount: { $sum: '$value' } } }]),
  ]);
  const productIds = [...new Set([...numbers.keys(), ...campaigns.flatMap((c) => (c.reward?.bundle ?? []).map((b) => String(b.product)))])];
  const [products, costs] = await Promise.all([loadProducts(productIds), cost ? costsOf(productIds) : new Map()]);
  const amountOf = (rows, id) => roundMoney(rows.find((r) => same(r._id, id))?.amount ?? 0);
  /** Cost of some units: null when a product has no cost yet. */
  const worth = (lines) => (cost ? (lines.some((l) => costs.get(String(l.product)) == null) ? null : roundMoney(lines.reduce((n, l) => n + costs.get(String(l.product)) * l.qty, 0))) : undefined);

  const heldBy = (kind, ref) => [...numbers].flatMap(([product, n]) => n.usedBy.filter((u) => u.kind === kind && same(u.ref, ref) && u.reserved > 0).map((u) => ({ product, qty: u.reserved })));
  const rows = [
    ...campaigns.map((c) => {
      const held = heldBy('campaign', c._id);
      const max = campaignMax(c);
      const boost = c.kind === 'boost';
      return {
        type: 'campaign',
        _id: c._id,
        kind: c.kind,
        titleAr: c.titleAr,
        titleEn: c.titleEn,
        status: c.status,
        approval: approvalView(c.approval),
        applyUntil: c.applyUntil,
        resultAt: c.resultAt,
        endsAt: c.endsAt,
        places: c.places,
        chosen: counts.get(String(c._id))?.accepted ?? 0,
        budget: { cash: (boost ? c.boost?.budget : c.budget?.cash) ?? null, units: c.budget?.units ?? null },
        max: boost ? { cash: c.boost?.budget ?? null, units: 0 } : max,
        used: { cash: boost ? c.boost?.used ?? 0 : roundMoney((counts.get(String(c._id))?.accepted ?? 0) * (c.reward?.cash ?? 0)) },
        paid: amountOf(paid, c._id),
        held: held.reduce((n, l) => n + l.qty, 0),
        ...(cost ? { heldCost: worth(held) } : {}),
        limited: campaignLimited(c),
        warnings: campaignWarnings(c, now),
      };
    }),
    ...challenges.map((c) => {
      const used = spend.get(String(c._id));
      return {
        type: 'challenge',
        _id: c._id,
        kind: c.metric,
        period: c.period,
        titleAr: c.nameAr,
        titleEn: c.nameEn,
        status: c.approval?.state === 'waiting' ? 'review' : 'running',
        approval: approvalView(c.approval),
        levels: c.levels.map((l) => ({ target: l.target, rewardType: l.rewardType, value: l.value })),
        endsAt: c.endsAt,
        budget: { cash: c.budget?.cash ?? null, points: c.budget?.points ?? null },
        max: null,
        used,
        paid: amountOf(paidAwards, c._id),
        held: 0,
        limited: challengeLimited(c),
        warnings: challengeWarnings(c, used, now),
      };
    }),
  ];
  const stock = [...numbers]
    .filter(([, n]) => n.reserved > 0 || n.allocated > 0)
    .map(([id, n]) => {
      const p = products.get(id);
      return {
        product: { _id: id, nameAr: p?.nameAr ?? '', nameEn: p?.nameEn ?? '', image: p?.images?.[0] ?? null },
        held: n.reserved,
        sent: n.sent,
        store: p?.stock ?? 0,
        ...(cost ? { heldCost: worth([{ product: id, qty: n.reserved }]) } : {}),
        by: n.usedBy.filter((u) => u.reserved > 0).map((u) => ({ kind: u.kind, ref: u.ref, label: u.label, qty: u.reserved })),
      };
    })
    .sort((a, b) => b.held - a.held);
  return { rows, stock };
};

/** Free products sent to real partners, newest first, with their cost and the content due for them. */
export const freeProducts = async ({ page = 1, limit = 25, cost = false, partner = null } = {}) => {
  const filter = { pr: { $ne: null }, 'pr.partner': partner ?? { $nin: await demoPartnerIds() }, orderStatus: { $nin: ['cancelled', 'returned'] } };
  const [orders, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).select('pr items.product items.name items.nameAr items.quantity orderStatus createdAt').lean(),
    Order.countDocuments(filter),
  ]);
  const ids = orders.map((o) => o._id);
  const [refs, labels, entries, requests, costs] = await Promise.all([
    partnerRefs(orders.map((o) => o.pr.partner)),
    prLabels(orders),
    CampaignEntry.find({ order: { $in: ids } }).select('order delivery').lean(),
    PrRequest.find({ order: { $in: ids } }).select('order delivery').lean(),
    cost ? OrderCost.find({ order: { $in: ids } }).select('order lines').lean() : [],
  ]);
  const tasks = new Map([...entries, ...requests].map((t) => [String(t.order), t.delivery]));
  const contents = await PartnerContent.find({ _id: { $in: [...tasks.values()].flatMap((d) => d?.items ?? []) }, status: 'approved' }).select('_id format').lean();
  const rows = orders.map((o) => {
    const d = tasks.get(String(o._id));
    const lines = costs.find((c) => same(c.order, o._id))?.lines;
    const known = lines?.length && lines.every((l) => l.unitCost != null);
    return {
      _id: o._id,
      ref: orderRef(o._id),
      at: o.createdAt,
      status: o.orderStatus,
      partner: refs.get(String(o.pr.partner)) ?? null,
      source: { kind: o.pr.kind, ref: o.pr.ref, label: labels.get(String(o._id))?.label ?? '' },
      items: o.items.map((i) => ({ nameAr: i.nameAr || i.name, nameEn: i.name, qty: i.quantity })),
      ...(cost ? { cost: known ? roundMoney(lines.reduce((n, l) => n + l.unitCost * l.quantity, 0)) : null } : {}),
      /** null = nothing was asked for (a gift, or a sales campaign). */
      content: d ? { required: d.count, textAr: requiredText(d.anyOf, d.count, 'ar'), textEn: requiredText(d.anyOf, d.count, 'en'), approved: Math.min(d.count, contents.filter((c) => d.anyOf.includes(c.format) && d.items.some((id) => same(id, c._id))).length), state: d.state } : null,
    };
  });
  return { rows, page, pages: Math.max(1, Math.ceil(total / limit)), total };
};
