// src/services/partners/campaigns/people.js — who worked in a campaign: finished, working, and not started yet (and why).
import CampaignEntry from '../../../models/CampaignEntry.js';
import CommissionTransaction from '../../../models/CommissionTransaction.js';
import PartnerCampaign from '../../../models/PartnerCampaign.js';
import PartnerContent from '../../../models/PartnerContent.js';
import User from '../../../models/User.js';
import { idleGroup, sellersAmong } from '../challengePeople.js';
import { CLOSE_SHARE } from '../challenges.js';
import { demoPartnerIds, realPartners } from '../demo.js';
import { roundMoney } from '../program.js';
import { oid, same } from '../shared.js';
import { effectiveTabs } from '../view.js';
import { inAudience } from './basics.js';
import { boostUsageOfRow } from './boost.js';

/** The partners a campaign counts once the results are out. */
export const IN_CAMPAIGN = { status: { $in: ['accepted', 'done'] } };

// ── Pure ──

/**
 * Where one chosen partner stands. `contents` = the posts of their task.
 * state: reached | close | started | notStarted; `group` says why someone hasn't started.
 */
export const entryProgress = (entry, campaign, contents = []) => {
  const d = entry.delivery;
  const late = ['late', 'missed'].includes(d?.state);
  if (campaign.kind === 'sales') {
    const goal = campaign.sales?.target ?? 0;
    const value = entry.sales?.value ?? 0;
    const reached = Boolean(entry.sales?.reached) || entry.status === 'done';
    const state = reached ? 'reached' : value >= CLOSE_SHARE * goal && value > 0 ? 'close' : value > 0 ? 'started' : 'notStarted';
    return { value, goal, state, late: false, waiting: 0, lastAt: entry.sales?.reachedAt ?? null, group: state === 'notStarted' ? 'noSales' : null };
  }
  const goal = d?.count ?? campaign.content?.count ?? 1;
  const fits = contents.filter((c) => !d?.anyOf?.length || d.anyOf.includes(c.format));
  const approved = Math.min(goal, fits.filter((c) => c.status === 'approved').length);
  const waiting = fits.filter((c) => ['in_review', 'changes'].includes(c.status)).length;
  const done = entry.status === 'done' || d?.state === 'done';
  const value = done && !approved ? goal : approved;
  const state = done ? 'reached' : value > 0 || waiting > 0 ? 'started' : 'notStarted';
  const lastAt = contents.map((c) => c.createdAt).sort((a, b) => +new Date(b) - +new Date(a))[0] ?? null;
  let group = null;
  if (state === 'notStarted') group = ['quit', 'cancelled'].includes(d?.state) ? 'quit' : late ? 'late' : d?.state === 'waiting_product' ? 'noProduct' : 'toDeliver';
  return { value, goal, state, late: late && !done, waiting, lastAt, group };
};

const STATE = { reached: 0, close: 1, started: 1 };
const time = (d) => (d ? +new Date(d) : Infinity);
/** Finished first, then the closest to finishing; equal ones by who moved first. */
export const rankPeople = (rows) =>
  [...rows]
    .sort((a, b) => STATE[a.state] - STATE[b.state] || b.value / (b.goal || 1) - a.value / (a.goal || 1) || (b.waiting ?? 0) - (a.waiting ?? 0) || time(a.lastAt) - time(b.lastAt) || String(a.name).localeCompare(String(b.name)))
    .map((r, i) => ({ ...r, rank: i + 1 }));

const IDLE_ORDER = ['late', 'toDeliver', 'noProduct', 'noSales', 'sells', 'never', 'quit'];
const sortGroups = (rows) => rows.sort((a, b) => IDLE_ORDER.indexOf(a.group) - IDLE_ORDER.indexOf(b.group) || String(a.name).localeCompare(String(b.name)));

// ── Database ──

const personOf = (u) => ({ partner: u._id, name: u.name, code: u.referralCode ?? null, avatar: u.avatar || '', tier: u.partner?.tier ?? null });
const FIELDS = 'name referralCode avatar partner';

const boostPeople = async (c, { money, settings }) => {
  const real = await realPartners();
  const rows = await CommissionTransaction.find({ ...real, kind: 'order', status: { $ne: 'reversed' }, 'lines.campaign': c._id }).select('partner lines rate createdAt').lean();
  const by = new Map();
  for (const r of rows) {
    const p = by.get(String(r.partner)) ?? { orders: 0, sales: 0, extra: 0, lastAt: null };
    p.orders += 1;
    p.sales += r.lines.filter((l) => same(l.campaign, c._id)).reduce((n, l) => n + l.base, 0);
    p.extra += boostUsageOfRow(r).get(String(c._id)) ?? 0;
    if (!p.lastAt || r.createdAt > p.lastAt) p.lastAt = r.createdAt;
    by.set(String(r.partner), p);
  }
  const users = await User.find({ $or: [{ _id: { $in: [...by.keys()] } }, ...(c.status === 'running' ? [{ 'partner.isPartner': true, _id: { $nin: await demoPartnerIds() } }] : [])] }).select(FIELDS).lean();
  const sold = users.filter((u) => by.has(String(u._id)));
  const most = Math.max(0, ...[...by.values()].map((p) => p.sales));
  const ranked = rankPeople(
    sold.map((u) => {
      const p = by.get(String(u._id));
      return { ...personOf(u), state: 'started', value: roundMoney(p.sales), goal: most, orders: p.orders, ...(money ? { earned: roundMoney(p.extra) } : {}), lastAt: p.lastAt };
    })
  );
  const rest = users.filter((u) => !by.has(String(u._id)) && inAudience(c, u, settings) && effectiveTabs(u, settings).campaigns);
  const sellers = await sellersAmong(rest.map((u) => u._id));
  return { rows: ranked, idle: sortGroups(rest.map((u) => ({ ...personOf(u), group: idleGroup({ times: 0, sells: sellers.has(String(u._id)) }) }))) };
};

/** { rows: ranked people who started, idle: who hasn't }. Amounts only with `money`. */
export const campaignPeople = async (c, { money = false, settings }) => {
  if (c.kind === 'boost') return boostPeople(c, { money, settings });
  const entries = await CampaignEntry.find({ campaign: c._id, ...IN_CAMPAIGN }).lean();
  const [users, contents, awards] = await Promise.all([
    User.find({ _id: { $in: entries.map((e) => e.partner) } }).select(FIELDS).lean(),
    PartnerContent.find({ _id: { $in: entries.flatMap((e) => e.delivery?.items ?? []) } }).select('format status createdAt').lean(),
    money ? CommissionTransaction.find({ _id: { $in: entries.map((e) => e.award).filter(Boolean) }, status: { $ne: 'reversed' } }).select('amount').lean() : [],
  ]);
  const person = new Map(users.map((u) => [String(u._id), personOf(u)]));
  const post = new Map(contents.map((x) => [String(x._id), x]));
  const all = entries
    .filter((e) => person.has(String(e.partner)))
    .map((e) => {
      const award = e.award ? awards.find((a) => same(a._id, e.award)) : null;
      return {
        ...person.get(String(e.partner)),
        entry: e._id,
        deliverBy: e.delivery?.deliverBy ?? e.sales?.windowEnd ?? null,
        needsAddress: Boolean(e.needsAddress),
        ...(award ? { earned: award.amount } : {}),
        ...entryProgress(e, c, (e.delivery?.items ?? []).map((id) => post.get(String(id))).filter(Boolean)),
      };
    });
  return { rows: rankPeople(all.filter((r) => r.state !== 'notStarted')), idle: sortGroups(all.filter((r) => r.state === 'notStarted')) };
};

/** One partner across the campaigns, and the posts of this one, for the side panel. */
export const campaignPartner = async (c, partnerId, { money = false } = {}) => {
  const id = oid(partnerId);
  const [entry, others, paid] = await Promise.all([
    CampaignEntry.findOne({ campaign: c._id, partner: id }).lean(),
    CampaignEntry.find({ partner: id, ...IN_CAMPAIGN }).select('campaign status delivery.state sales.reached').sort({ createdAt: -1 }).lean(),
    money ? CommissionTransaction.aggregate([{ $match: { partner: id, campaign: { $ne: null }, kind: { $in: ['campaign', 'reversal'] }, status: { $ne: 'reversed' } } }, { $group: { _id: null, amount: { $sum: '$amount' } } }]) : [],
  ]);
  const [posts, campaigns] = await Promise.all([
    PartnerContent.find({ _id: { $in: entry?.delivery?.items ?? [] } }).select('format status platform createdAt').sort({ createdAt: -1 }).lean(),
    PartnerCampaign.find({ _id: { $in: others.slice(0, 7).map((e) => e.campaign) } }).select('titleAr titleEn').lean(),
  ]);
  const finished = (e) => e.status === 'done' || e.delivery?.state === 'done' || Boolean(e.sales?.reached);
  return {
    record: { joined: others.length, done: others.filter(finished).length, ...(money ? { cash: roundMoney(paid[0]?.amount ?? 0) } : {}) },
    posts,
    recent: others
      .slice(0, 7)
      .filter((e) => !same(e.campaign, c._id))
      .map((e) => ({ ...campaigns.find((x) => same(x._id, e.campaign)), done: finished(e) }))
      .filter((x) => x._id)
      .slice(0, 6),
    needsAddress: Boolean(entry?.needsAddress),
    receivedAt: entry?.receivedAt ?? null,
    deliverBy: entry?.delivery?.deliverBy ?? entry?.sales?.windowEnd ?? null,
  };
};
