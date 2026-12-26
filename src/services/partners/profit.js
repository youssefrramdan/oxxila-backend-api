// src/services/partners/profit.js
//
// What the store keeps from the partners' sales, for the team's report:
//
//   net profit = sales after discounts and returns − the goods − commissions − rewards − points − free products − shipping
//
//  - Goods: the cost kept on the order. A product that had none that day uses its cost of today (`estimated`); with no cost
//    at all the result is incomplete (null), never a profit that forgot something.
//  - Shipping: what the store pays instead of the buyer. An order the buyer paid shipping for costs nothing here; a free one
//    and a free product cost the delivery price of its area.
//  - Points: the ones the programme gave (challenge prizes, orders with the code), each at what it costs the store: the
//    owner's number, or what a point buys in the rewards list (`pointValueOf`). With neither, the result is incomplete.
//  - Realised: the order was delivered, its returns window ended and its commission is due for good. Expected: the rest of
//    the live orders. The two always add up to the total.
//  - ROI = net profit ÷ what was paid to the partner (or for the campaign), in %.
// The top half is pure; test/partnerProfit.test.js runs it without a database.
import CampaignEntry from '../../models/CampaignEntry.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import District from '../../models/District.js';
import Governorate from '../../models/Governorate.js';
import Order from '../../models/Order.js';
import OrderCost from '../../models/OrderCost.js';
import PartnerCampaign from '../../models/PartnerCampaign.js';
import PartnerClick from '../../models/PartnerClick.js';
import PartnerContent from '../../models/PartnerContent.js';
import PointsTransaction from '../../models/PointsTransaction.js';
import ReturnRequest from '../../models/ReturnRequest.js';
import Reward from '../../models/Reward.js';
import { costsOf, unitCostOf } from '../productCosts.js';
import { attributionRules } from './attribution.js';
import { loadProducts } from './campaigns/basics.js';
import { LIVE_SALE, standing } from './ledger.js';
import { LIVE_ORDER, roundMoney } from './program.js';
import { DAY } from './shared.js';
import { conversionOf } from './tracking.js';

// ── Pure ──

const sum = (list, pick) => list.reduce((n, x) => n + (pick(x) || 0), 0);

/** The lines of an order that stayed with the buyer: { product, quantity, net, share, unitCost, estimated }. */
export const keptLines = (order, { returned = [], snapshot = null, costs = new Map() } = {}) => {
  const paid = order.subtotal > 0 ? Math.max(0, order.subtotal - (order.discountAmount || 0)) / order.subtotal : 0;
  const lines = order.items.map((item) => {
    const back = sum(returned.filter((r) => String(r.orderItemId) === String(item._id)), (r) => r.quantity);
    const quantity = Math.max(0, item.quantity - back);
    const kept = snapshot?.find((l) => String(l.item) === String(item._id))?.unitCost ?? null;
    const unitCost = kept ?? unitCostOf(item, costs);
    return { product: String(item.product), quantity, net: item.price * quantity * paid, unitCost, estimated: kept == null && unitCost != null };
  });
  const all = sum(lines, (l) => l.net);
  return lines.filter((l) => l.quantity > 0).map((l) => ({ ...l, share: all > 0 ? l.net / all : 0 }));
};

/** What a delivery costs the store: nothing when the buyer paid for it. null = its area is gone. */
export const shippingOf = (order, tariff) => (order.shippingPrice > 0 ? 0 : tariff ?? null);

/** Adds up sales ({ sales, commission, shipping, lines }), or only the part of `wanted` products in them. */
export const addUp = (list, wanted = null) => {
  const out = { orders: 0, sales: 0, goods: 0, commission: 0, shipping: 0, missing: { products: new Set(), shipping: 0 }, estimated: 0 };
  for (const sale of list) {
    const lines = wanted ? sale.lines.filter((l) => wanted.has(l.product)) : sale.lines;
    if (wanted && !lines.length) continue;
    const share = wanted ? sum(lines, (l) => l.share) : 1;
    out.orders += 1;
    out.sales += sale.sales * share;
    out.commission += sale.commission * (wanted ? sum(lines, (l) => l.paidShare ?? l.share) : 1);
    if (sale.shipping == null) out.missing.shipping += 1;
    else out.shipping += sale.shipping * share;
    for (const line of lines) {
      if (line.unitCost == null) out.missing.products.add(line.product);
      else out.goods += line.unitCost * line.quantity;
    }
    if (lines.some((l) => l.estimated)) out.estimated += 1;
  }
  for (const key of ['sales', 'goods', 'commission', 'shipping']) out[key] = roundMoney(out[key]);
  return out;
};

export const isComplete = (...parts) => parts.every((p) => p.missing.products.size === 0 && p.missing.shipping === 0);

/** The bottom line. `paid` = all that went to the partner or the campaign, free products included. */
export const settle = ({ contribution, paid, complete }) => {
  const net = complete ? roundMoney(contribution - paid) : null;
  return { net, paid: roundMoney(paid), roi: complete && paid > 0 ? Math.round((net / paid) * 1000) / 10 : null };
};

/** A partner's or the whole program's profit. `money` = { commission, rewards } as the report shows them. */
export const profitOf = ({ sold, gifts, money }) => {
  const free = roundMoney(gifts.goods + gifts.shipping);
  const given = money.points ?? { count: 0, cost: 0 };
  const points = roundMoney(given.cost);
  const complete = isComplete(sold, gifts) && given.cost != null;
  return {
    sales: sold.sales,
    goods: sold.goods,
    shipping: sold.shipping,
    commission: money.commission,
    rewards: money.rewards,
    points,
    pointsCount: given.count,
    free,
    complete,
    /** Which of these amounts miss something: { goods, shipping, free, points }. */
    partial: { goods: sold.missing.products.size > 0, shipping: sold.missing.shipping > 0, free: !isComplete(gifts), points: given.cost == null },
    ...settle({ contribution: sold.sales - sold.goods - sold.shipping, paid: money.commission + money.rewards + points + free, complete }),
  };
};

/**
 * What one point costs the store, in EGP: the owner's number, else the most a point buys in the rewards list (a fixed
 * discount, or a free product at its cost). null = nobody knows. `costs`: Map(productId → cost).
 */
export const pointValueOf = (own, rewards = [], costs = new Map()) => {
  if (own != null) return { value: own, source: 'owner' };
  const values = rewards
    .map((r) => (r.type === 'fixed' ? r.value : r.type === 'freeProduct' ? costs.get(String(r.product)) : null) / r.pointsCost)
    .filter((n) => Number.isFinite(n) && n > 0);
  return values.length ? { value: Math.max(...values), source: 'rewards' } : { value: null, source: null };
};

/** { count, cost } of these points. No points cost nothing, whatever a point is worth. */
export const pointsCost = (count, value) => ({ count, cost: count === 0 ? 0 : value == null ? null : roundMoney(count * value) });

/** Has this ledger row reached its end? What stands and is not yet due for good is still expected. */
export const isRealised = (row) => row.status === 'available';

/** The order rows by where they stand: { state, orders, sales, commission }. A cancelled one shows what was lost. */
export const byStanding = (rows) =>
  ['pending', 'holding', 'available', 'reversed'].map((state) => {
    const list = rows.filter((r) => standing(r) === state);
    const lost = state === 'reversed';
    return { state, orders: list.length, sales: roundMoney(sum(list, (r) => (r.base || 0) - (lost ? 0 : r.returnedBase || 0))), commission: lost ? 0 : roundMoney(sum(list, (r) => r.amount)) };
  });

/** The extra commission a boost campaign paid on one sale, after returns. */
export const boostExtra = (row, sale, campaignId) => {
  let extra = 0;
  const first = new Map();
  for (const l of row.lines ?? []) first.set(String(l.product), (first.get(String(l.product)) ?? 0) + l.base);
  for (const l of row.lines ?? []) {
    if (String(l.campaign) !== String(campaignId)) continue;
    const before = first.get(String(l.product));
    const kept = before > 0 ? Math.min(1, sum(sale.lines.filter((x) => x.product === String(l.product)), (x) => x.net) / before) : 0;
    extra += (Math.max(0, l.rate - row.rate) * l.base * kept) / 100;
  }
  return roundMoney(extra);
};

const ENGAGEMENT = ['likes', 'comments', 'shares', 'saves'];
/** How good a partner's approved posts are: the team's stars, and the interactions each 100 views brought. */
export const qualityOf = (posts) => {
  const stars = posts.map((p) => p.rating?.stars).filter((n) => n != null);
  const seen = posts.filter((p) => p.stats?.views > 0);
  const views = sum(seen, (p) => p.stats.views);
  const engagement = sum(seen, (p) => sum(ENGAGEMENT, (key) => p.stats[key]));
  return {
    posts: posts.length,
    rated: stars.length,
    stars: stars.length ? Math.round((sum(stars, (n) => n) / stars.length) * 10) / 10 : null,
    views,
    engagement: views ? Math.round((engagement / views) * 1000) / 10 : null,
  };
};

// ── Database ──

/** Map(orderId → delivery price of its area). An "other" area pays the governorate's, as in the checkout. */
const tariffsOf = async (orders) => {
  const free = orders.filter((o) => !(o.shippingPrice > 0));
  const ids = (key) => [...new Set(free.map((o) => o.shippingAddress?.[key]).filter(Boolean).map(String))];
  const [districts, governorates] = await Promise.all([
    District.find({ _id: { $in: ids('districtId') }, isCovered: true }).select('shippingPrice').lean(),
    Governorate.find({ _id: { $in: ids('governorateId') } }).select('shippingPrice').lean(),
  ]);
  const price = new Map([...districts, ...governorates].map((row) => [String(row._id), row.shippingPrice]));
  return new Map(free.map((o) => [String(o._id), price.get(String(o.shippingAddress?.districtId)) ?? price.get(String(o.shippingAddress?.governorateId))]));
};

const ORDER_FIELDS = 'items._id items.product items.quantity items.price items.bundle subtotal discountAmount shippingPrice shippingAddress.districtId shippingAddress.governorateId pr orderStatus';

/** Map(orderId → { lines, shipping, pr }) for these orders. */
const loadOrders = async (filter) => {
  const orders = await Order.find(filter).select(ORDER_FIELDS).lean();
  const ids = orders.map((o) => o._id);
  const [returns, snapshots, costs, tariffs] = await Promise.all([
    ReturnRequest.find({ order: { $in: ids }, refundStatus: 'refunded' }).select('order items').lean(),
    OrderCost.find({ order: { $in: ids } }).select('order lines').lean(),
    costsOf([...new Set(orders.flatMap((o) => o.items.flatMap((i) => [i.product, ...(i.bundle ?? []).map((p) => p.product)])).map(String))]),
    tariffsOf(orders),
  ]);
  const returnedOf = new Map();
  for (const r of returns) returnedOf.set(String(r.order), [...(returnedOf.get(String(r.order)) ?? []), ...r.items]);
  const snapshotOf = new Map(snapshots.map((s) => [String(s.order), s.lines]));
  return new Map(
    orders.map((o) => {
      const id = String(o._id);
      return [id, { pr: o.pr, delivered: ['delivered', 'partially_returned'].includes(o.orderStatus), lines: keptLines(o, { returned: returnedOf.get(id), snapshot: snapshotOf.get(id), costs }), shipping: shippingOf(o, tariffs.get(id)) }];
    })
  );
};

/** The part of the commission each line earned: a boost pays some lines more than others (pure). */
export const withPaidShare = (lines, row) => {
  if (!row.lines?.length) return lines;
  const rate = new Map(row.lines.map((l) => [String(l.product), l.rate]));
  const weight = (l) => l.net * (rate.get(l.product) ?? row.rate ?? 0);
  const all = sum(lines, weight);
  return all > 0 ? lines.map((l) => ({ ...l, paidShare: weight(l) / all })) : lines;
};

const orderIdOf = (row) => String(row.order?._id ?? row.order);

/** Commission rows of live orders as sales, with `row` kept. A row whose order was deleted counts with an unknown cost. */
const loadSales = async (rows) => {
  const orders = await loadOrders({ _id: { $in: [...new Set(rows.filter((r) => r.order).map(orderIdOf))] } });
  return rows.map((row) => {
    const order = orders.get(orderIdOf(row));
    return { row, sales: (row.base || 0) - (row.returnedBase || 0), commission: row.amount || 0, shipping: order ? order.shipping : null, lines: withPaidShare(order?.lines ?? [], row) };
  });
};

/** Free products that were sent (or are on their way), as "sales" that brought nothing. */
const loadGifts = async (filter) => {
  const orders = await loadOrders({ ...LIVE_ORDER, ...filter });
  return [...orders.values()].map((o) => ({ sales: 0, commission: 0, shipping: o.shipping, lines: o.lines, pr: o.pr, delivered: o.delivered }));
};

/** The points a partner earns for the programme's work; what they earn as a customer is the loyalty programme's cost. */
const PARTNER_POINTS = ['partner_challenge', 'referral_first', 'referral_repeat'];

/** What a point costs now, for the report. */
export const loadPointValue = async (settings) => {
  if (settings.partnerPointCost != null) return pointValueOf(settings.partnerPointCost);
  const rewards = await Reward.find({ isActive: true, type: { $in: ['fixed', 'freeProduct'] } }).select('type value product pointsCost').lean();
  return pointValueOf(null, rewards, await costsOf(rewards.filter((r) => r.product).map((r) => String(r.product))));
};

/** Points given to these partners in the period: [{ user, points, status }]. A prize taken back is a row of its own. */
const loadPoints = (ids, start, end) =>
  PointsTransaction.find({ user: { $in: ids }, kind: { $in: PARTNER_POINTS }, status: { $ne: 'reversed' }, createdAt: { $gte: start, $lte: end } }).select('user points status').lean();

const byPartner = (list, partnerOf) => {
  const out = new Map();
  for (const x of list) {
    const key = String(partnerOf(x));
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(x);
  }
  return out;
};

const namesOf = async (ids) => {
  const products = await loadProducts([...ids]);
  return [...ids].map((id) => ({ _id: id, nameAr: products.get(id)?.nameAr ?? '', nameEn: products.get(id)?.nameEn ?? '' }));
};

/**
 * Profit of the report's partners: { partners: Map(id → profit), total, missing }. `rows` = the live order rows of the
 * period, `money` = Map(partnerId → { commission, rewards, realised: { commission, rewards } }).
 */
export const partnersProfit = async ({ ids, rows, money, start, end, settings }) => {
  const [sales, gifts, given, pointValue] = await Promise.all([
    loadSales(rows),
    loadGifts({ 'pr.partner': { $in: ids }, createdAt: { $gte: start, $lte: end } }),
    loadPoints(ids, start, end),
    loadPointValue(settings),
  ]);
  const pointsOf = byPartner(given, (p) => p.user);
  const worth = (list) => pointsCost(sum(list, (p) => p.points), pointValue.value);
  const salesOf = byPartner(sales, (s) => s.row.partner);
  const giftsOf = byPartner(gifts, (g) => g.pr.partner);
  const none = { commission: 0, rewards: 0 };
  const partners = new Map(ids.map(String).map((id) => [id, profitOf({ sold: addUp(salesOf.get(id) ?? []), gifts: addUp(giftsOf.get(id) ?? []), money: { ...(money.get(id) ?? none), points: worth(pointsOf.get(id) ?? []) } })]));
  const [sold, free] = [addUp(sales), addUp(gifts)];
  const all = [...money.values()];
  const total = { commission: roundMoney(sum(all, (m) => m.commission)), rewards: roundMoney(sum(all, (m) => m.rewards)) };
  const done = { commission: roundMoney(sum(all, (m) => m.realised?.commission)), rewards: roundMoney(sum(all, (m) => m.realised?.rewards)) };
  /** One side of the total: what is due for good, or what is still on its way. */
  const side = (realised) =>
    profitOf({
      sold: addUp(sales.filter((s) => isRealised(s.row) === realised)),
      gifts: addUp(gifts.filter((g) => g.delivered === realised)),
      money: {
        commission: realised ? done.commission : roundMoney(total.commission - done.commission),
        rewards: realised ? done.rewards : roundMoney(total.rewards - done.rewards),
        points: worth(given.filter((p) => (p.status === 'confirmed') === realised)),
      },
    });
  return {
    partners,
    total: { ...profitOf({ sold, gifts: free, money: { ...total, points: worth(given) } }), estimated: sold.estimated + free.estimated },
    realised: side(true),
    expected: side(false),
    pointValue,
    missing: { products: await namesOf(new Set([...sold.missing.products, ...free.missing.products])), shipping: sold.missing.shipping + free.missing.shipping },
  };
};

/** Map(partnerId → how good their approved posts of the period are). */
export const partnersQuality = async (ids, start, end) => {
  const posts = await PartnerContent.find({ partner: { $in: ids }, demo: { $ne: true }, status: 'approved', 'review.at': { $gte: start, $lte: end } }).select('partner rating stats').lean();
  return new Map([...byPartner(posts, (p) => p.partner)].map(([id, list]) => [id, qualityOf(list)]));
};

/** Map(partnerId → { visitors, buyers, conversion }) between two days ('2026-12-01'), both included. */
export const partnersConversion = async (ids, from, to) => {
  const rows = await PartnerClick.aggregate([
    { $match: { partner: { $in: ids }, day: { $gte: from, $lte: to } } },
    { $group: { _id: { partner: '$partner', visitor: '$visitor' }, bought: { $max: { $cond: [{ $ne: [{ $ifNull: ['$orderedAt', null] }, null] }, 1, 0] } } } },
    { $group: { _id: '$_id.partner', visitors: { $sum: 1 }, buyers: { $sum: '$bought' } } },
  ]);
  return new Map(rows.map(({ _id, visitors, buyers }) => [String(_id), { visitors, buyers, conversion: conversionOf({ visitors, buyers }) }]));
};

const RAN = ['open', 'closed', 'running', 'done'];

/**
 * ROI of the campaigns that ran in the period, each from its first day until now. Whose sales count:
 *   boost   — the lines that paid its extra commission. What it costs is that extra.
 *   sales   — orders of those who joined, inside their own window.
 *   content — orders with the campaign's products (all orders when it has none) after each partner's first approved post,
 *             for as long as a partner's link counts. They followed the post; nothing proves it caused them.
 */
export const campaignsRoi = async ({ start, end, samples, settings, cost = false }) => {
  const campaigns = await PartnerCampaign.find({
    demo: { $ne: true },
    status: { $in: RAN },
    $and: [
      { $or: [{ openedAt: { $lte: end } }, { openedAt: null, createdAt: { $lte: end } }] },
      { $or: [{ doneAt: null }, { doneAt: { $gte: start } }] },
    ],
  })
    .select('kind titleAr titleEn status reward.bundle boost.products openedAt createdAt doneAt')
    .sort({ openedAt: -1, _id: -1 })
    .lean();
  if (!campaigns.length) return [];
  const ids = campaigns.map((c) => c._id);
  const real = { partner: { $nin: samples } };
  const [entries, posts, rewards, gifts] = await Promise.all([
    CampaignEntry.find({ campaign: { $in: ids }, ...real, demo: { $ne: true }, status: { $in: ['accepted', 'done'] } }).select('campaign partner sales').lean(),
    PartnerContent.find({ 'task.kind': 'campaign', 'task.ref': { $in: ids }, ...real, status: 'approved' }).select('task.ref partner postedAt createdAt').lean(),
    CommissionTransaction.find({ campaign: { $in: ids }, ...real, kind: { $in: ['campaign', 'reversal'] }, status: { $ne: 'reversed' } }).select('campaign amount').lean(),
    cost ? loadGifts({ 'pr.kind': 'campaign', 'pr.ref': { $in: ids }, 'pr.partner': { $nin: samples } }) : [],
  ]);
  const people = [...new Set([...entries.map((e) => e.partner), ...posts.map((p) => p.partner)].map(String))];
  const rows = await CommissionTransaction.find({ ...LIVE_SALE, $or: [{ partner: { $in: people } }, { 'lines.campaign': { $in: ids }, ...real }] })
    .select('partner order base returnedBase amount rate lines createdAt')
    .lean();
  const fixes = await CommissionTransaction.find({ reverses: { $in: rows.map((r) => r._id) } }).select('reverses amount').lean();
  const fixed = byPartner(fixes, (f) => f.reverses);
  const all = (await loadSales(rows)).map((s) => ({ ...s, commission: s.commission + sum(fixed.get(String(s.row._id)) ?? [], (f) => f.amount) }));

  const linkDays = attributionRules(settings).windowDays;
  return campaigns.map((c) => {
    const mine = (list, key) => list.filter((x) => String(key(x)) === String(c._id));
    const joined = mine(entries, (e) => e.campaign);
    const work = mine(posts, (p) => p.task.ref);
    /** Each partner's window: { partner, from, to }. */
    const windows =
      c.kind === 'sales'
        ? joined.filter((e) => e.sales?.windowStart).map((e) => ({ partner: String(e.partner), from: +e.sales.windowStart, to: e.sales.windowEnd ? +e.sales.windowEnd : Infinity }))
        : [...byPartner(work, (p) => p.partner)].map(([partner, list]) => {
            const from = Math.min(...list.map((p) => +(p.postedAt ?? p.createdAt)));
            return { partner, from, to: from + linkDays * DAY };
          });
    const products = (c.kind === 'boost' ? c.boost?.products : c.kind === 'content' ? c.reward?.bundle?.map((b) => b.product) : null) ?? [];
    const wanted = products.length ? new Set(products.map(String)) : null;
    const sales =
      c.kind === 'boost'
        ? all.filter((s) => s.row.lines?.some((l) => String(l.campaign) === String(c._id)))
        : all.filter((s) => windows.some((w) => w.partner === String(s.row.partner) && +s.row.createdAt >= w.from && +s.row.createdAt <= w.to));
    const sold = addUp(sales, wanted);
    const free = addUp(gifts.filter((g) => String(g.pr.ref) === String(c._id)));
    const cash = roundMoney(sum(mine(rewards, (r) => r.campaign), (r) => r.amount));
    const extra = c.kind === 'boost' ? roundMoney(sum(sales, (s) => boostExtra(s.row, s, c._id))) : 0;
    return {
      _id: c._id,
      kind: c.kind,
      titleAr: c.titleAr,
      titleEn: c.titleEn,
      status: c.status,
      partners: c.kind === 'boost' ? new Set(sales.map((s) => String(s.row.partner))).size : joined.length,
      posts: work.length,
      orders: sold.orders,
      sales: sold.sales,
      cash: roundMoney(cash + extra),
      ...(cost
        ? {
            free: roundMoney(free.goods + free.shipping),
            complete: isComplete(sold, free),
            // The extra commission of a boost is the campaign's cost, so it is not taken off its sales as well.
            ...settle({
              contribution: sold.sales - sold.goods - sold.commission - sold.shipping + extra,
              paid: cash + extra + free.goods + free.shipping,
              complete: isComplete(sold, free),
            }),
          }
        : {}),
    };
  });
};
