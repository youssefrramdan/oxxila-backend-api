// src/services/partners/campaigns/boost.js — the extra commission a boost campaign adds.
import PartnerCampaign from '../../../models/PartnerCampaign.js';
import { roundMoney } from '../program.js';
import { oid, same } from '../shared.js';
import { inAudience } from './basics.js';

// ── Boost commission ──

/**
 * Boosted lines of an order. Returns null, or { lines, amount, campaignBoost, usage: Map(campaignId → extra EGP) }.
 * The commission base is split by line (line total minus its share of the discount); a line in a
 * running boost campaign that covers this partner gets `rate + extraRate` (the highest extra wins).
 * No line goes over `limit`, the owner's cap on this order (null = none).
 * An extra that would pass the campaign budget is cut to what is left.
 */
export const boostFor = async (order, ownerId, owner, settings, rate, limit = null) => {
  const room = limit == null ? Infinity : Math.max(0, limit - rate);
  if (!room) return null;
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
      if (!cur || c.boost.extraRate > cur.campaign.boost.extraRate) best.set(String(pid), { extra: Math.min(c.boost.extraRate, room), campaign: c });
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

export const finishBoostIfSpent = async (c) => {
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
