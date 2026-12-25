// src/services/partners/challenges.js
//
// Phase 3: the live ranking of a challenge round, the snapshot of finished rounds, what a partner
// sees of a challenge, and the "you won" notice. The counting rules are the ones in partners.js
// (`measure`); `measureMany` does the same for many partners with one query.
import logger from '../../config/logger.js';
import ChallengeAward from '../../models/ChallengeAward.js';
import ChallengeRound from '../../models/ChallengeRound.js';
import Order from '../../models/Order.js';
import PartnerChallenge from '../../models/PartnerChallenge.js';
import User from '../../models/User.js';
import { SALE_FIELDS, isSelfSale, ownerOfSale, soldBy } from './attribution.js';
import { challengeSpend, isSpent } from './budget.js';
import { demoPartnerIds, demoSales, realPartners } from './demo.js';
import { withoutRefused } from './ledger.js';
import { DELIVERED, commissionBase, firstOrders, getPartnerSettings, measure, periodWindow, roundMoney, LIVE_ORDER } from './program.js';
import { stepOf } from './prizes.js';
import { oid } from './shared.js';


/** "Close" = at least this share of the goal and not reached yet. */
export const CLOSE_SHARE = 0.7;

// ── Counting ──

/** Same numbers as `measure`, for many partners at once: Map(partnerId → { live, delivered, lastAt }). */
export const measureMany = async (ids, metric, start, end, settings) => {
  const out = new Map(ids.map((id) => [String(id), { live: 0, delivered: 0, lastAt: null }]));
  if (!ids.length) return out;
  if (metric === 'content') {
    const { freeApprovedCount } = await import('./content/challengeMetric.js');
    const counts = await freeApprovedCount(ids, start, end);
    for (const [id, n] of counts) out.set(id, { live: n, delivered: n, lastAt: null });
    return out;
  }
  let orders = (await Promise.all([Order.find({ pr: null, ...soldBy(ids), createdAt: { $gte: start, $lt: end }, ...LIVE_ORDER })
    .select(`${SALE_FIELDS} orderStatus subtotal discountAmount returnedAmount createdAt shippingAddress.phone`)
    .lean().then(withoutRefused), demoSales(ids, start, end)])).flat();
  if (!settings.partnerSelfCommission) orders = orders.filter((o) => !isSelfSale(o));

  let counted = orders;
  if (metric === 'newCustomers') {
    const firstIds = await firstOrders(orders);
    counted = orders.filter((o) => firstIds.has(String(o._id)));
  }
  const value = (o) => (metric === 'sales' ? commissionBase(o) : 1);
  for (const o of counted) {
    const row = out.get(ownerOfSale(o));
    if (!row) continue;
    row.live += value(o);
    if (DELIVERED.includes(o.orderStatus)) row.delivered += value(o);
    if (!row.lastAt || o.createdAt > row.lastAt) row.lastAt = o.createdAt;
  }
  for (const row of out.values()) {
    row.live = roundMoney(row.live);
    row.delivered = roundMoney(row.delivered);
  }
  return out;
};

/** Every active partner (none on sample data), with what is needed to tell who can take part in which challenge. */
export const partnerPool = async () => User.find({ 'partner.isPartner': true, _id: { $nin: await demoPartnerIds() } }).select('name referralCode avatar partner.tier partner.since partner.hiddenChallenges').lean();

/** Partners who can take part in a challenge today (active, not hidden from them). `pool` saves a query. */
export const eligiblePartners = async (challenge, pool) => {
  const all = pool ?? (await partnerPool());
  if (challenge.audience === 'some') {
    const ids = new Set((challenge.partners ?? []).map((p) => String(p._id ?? p)));
    return all.filter((u) => ids.has(String(u._id)));
  }
  return all.filter((u) => !(u.partner?.hiddenChallenges ?? []).some((h) => String(h) === String(challenge._id)));
};

export const byRank = (a, b) =>
  b.value - a.value ||
  b.delivered - a.delivered ||
  (a.lastAt ? +a.lastAt : Infinity) - (b.lastAt ? +b.lastAt : Infinity) ||
  String(a.name).localeCompare(String(b.name));

/** The ranked table of one round (everyone eligible; `rank` only for those who started). */
export const rankRound = async (challenge, win, { settings, users, upcoming = false } = {}) => {
  const [cfg, list] = await Promise.all([settings ?? getPartnerSettings(), users ?? eligiblePartners(challenge)]);
  const stats = upcoming ? new Map() : await measureMany(list.map((u) => u._id), challenge.metric, win.start, win.end, cfg);
  const levels = challenge.levels;
  const rows = list.map((u) => {
    const s = stats.get(String(u._id)) ?? { live: 0, delivered: 0, lastAt: null };
    const levelsReached = levels.filter((lv) => s.live >= lv.target).length;
    const goal = (levels[levelsReached] ?? levels.at(-1)).target;
    let status = 'notStarted';
    if (levelsReached > 0) status = 'reached';
    else if (s.live >= CLOSE_SHARE * goal) status = 'close';
    else if (s.live > 0) status = 'started';
    return {
      partner: u._id,
      name: u.name,
      code: u.referralCode ?? null,
      avatar: u.avatar || '',
      tier: u.partner?.tier ?? null,
      value: s.live,
      delivered: s.delivered,
      levelsReached,
      goal,
      percent: Math.min(100, Math.round((s.live / goal) * 100)),
      status,
      lastAt: s.lastAt,
    };
  });
  rows.sort(byRank);
  let rank = 0;
  for (const row of rows) row.rank = row.value > 0 ? ++rank : null;
  return { rows, stats: roundStats(rows) };
};

export const roundStats = (rows) => ({
  eligible: rows.length,
  joined: rows.filter((r) => r.value > 0).length,
  reached: rows.filter((r) => r.status === 'reached').length,
  close: rows.filter((r) => r.status === 'close').length,
  notStarted: rows.filter((r) => r.status === 'notStarted').length,
});

/** What was given in one round, from the awards as they are now. Cash/points amounts only with `money`. */
export const roundRewards = async (challengeIds, periodKeys, { money = false } = {}) => {
  const match = { ...(await realPartners()), challenge: { $in: challengeIds.map(oid) }, status: { $ne: 'cancelled' } };
  if (periodKeys) match.periodKey = { $in: periodKeys };
  const rows = await ChallengeAward.aggregate([
    { $match: match },
    {
      $group: {
        _id: { challenge: '$challenge', periodKey: '$periodKey', type: '$rewardType', status: '$status' },
        count: { $sum: 1 },
        value: { $sum: '$value' },
        partners: { $addToSet: '$partner' },
      },
    },
  ]);
  const out = new Map();
  for (const r of rows) {
    const key = `${r._id.challenge}|${r._id.periodKey}`;
    const o = out.get(key) ?? { awards: 0, pending: 0, confirmed: 0, cash: 0, points: 0, boosts: 0, _p: new Set() };
    o.awards += r.count;
    o[r._id.status] += r.count;
    r.partners.forEach((p) => o._p.add(String(p)));
    if (r._id.type === 'cash') o.cash += r.value;
    if (r._id.type === 'points') o.points += r.value;
    if (r._id.type === 'boost') o.boosts += r.count;
    out.set(key, o);
  }
  const done = (key) => {
    const o = out.get(key);
    if (!o) return { winners: 0, awards: 0, pending: 0, confirmed: 0, boosts: 0, ...(money ? { cash: 0, points: 0 } : {}) };
    return {
      winners: o._p.size,
      awards: o.awards,
      pending: o.pending,
      confirmed: o.confirmed,
      boosts: o.boosts,
      ...(money ? { cash: roundMoney(o.cash), points: o.points } : {}),
    };
  };
  return { get: (challengeId, periodKey) => done(`${challengeId}|${periodKey}`) };
};

// ── Finished rounds ──

/** A finished round's ranking, with what each partner got. Amounts only with `money`; a cancelled reward stays, marked. */
export const rankingWithAwards = (ranking, awards, { money = false } = {}) => {
  const byPartner = new Map();
  for (const a of awards) byPartner.set(String(a.partner), [...(byPartner.get(String(a.partner)) ?? []), a]);
  return ranking.map((r) => ({
    ...r,
    percent: Math.min(100, Math.round((r.value / r.goal) * 100)),
    awards: (byPartner.get(String(r.partner)) ?? []).map((a) => ({ level: a.level, rewardType: a.rewardType, status: a.status, ...(money ? { value: a.value } : {}) })),
  }));
};

/** Store the snapshot of one finished round. Safe to call twice (the first one stays). */
export const snapshotRound = async (challenge, win, { source = 'job', settings } = {}) => {
  const { rows, stats } = await rankRound(challenge, win, { settings });
  const started = rows.filter((r) => r.value > 0);
  const awards = await ChallengeAward.countDocuments({ ...(await realPartners()), challenge: challenge._id, periodKey: win.key, status: { $ne: 'cancelled' } });
  const top = started[0];
  const doc = {
    challenge: challenge._id,
    periodKey: win.key,
    periodStart: win.start,
    periodEnd: win.end,
    name: { ar: challenge.nameAr, en: challenge.nameEn },
    period: challenge.period,
    metric: challenge.metric,
    levels: challenge.levels.map((l) => ({ target: l.target, rewardType: l.rewardType, value: l.value })),
    ...stats,
    first: top ? { partner: top.partner, name: top.name, code: top.code, value: top.value } : null,
    awards,
    ranking: started.map((r) => ({
      partner: r.partner, name: r.name, code: r.code, rank: r.rank, value: r.value, delivered: r.delivered,
      levelsReached: r.levelsReached, goal: r.goal, status: r.status, lastAt: r.lastAt,
    })),
    idle: rows.filter((r) => !(r.value > 0)).map((r) => r.partner),
    source,
  };
  const res = await ChallengeRound.updateOne({ challenge: challenge._id, periodKey: win.key }, { $setOnInsert: doc }, { upsert: true });
  return res.upsertedCount > 0;
};

/** Every finished round of a challenge that has no snapshot yet (newest first, up to `max` back). */
export const ensureRounds = async (challenge, { now = new Date(), max = 30, source = 'job' } = {}) => {
  const current = periodWindow(challenge, now);
  if (!current) return 0;
  const wins = [];
  if (challenge.period === 'range') {
    if (current.end <= now) wins.push(current);
  } else {
    let w = periodWindow(challenge, new Date(+current.start - 1));
    for (let i = 0; i < max && w && w.end > challenge.createdAt; i += 1) {
      wins.push(w);
      w = periodWindow(challenge, new Date(+w.start - 1));
    }
  }
  if (!wins.length) return 0;
  const have = new Set(await ChallengeRound.distinct('periodKey', { challenge: challenge._id, periodKey: { $in: wins.map((w) => w.key) } }));
  const settings = await getPartnerSettings();
  let made = 0;
  for (const win of wins.filter((w) => !have.has(w.key))) {
    if (await snapshotRound(challenge, win, { source, settings })) made += 1;
  }
  return made;
};

/** Maintenance: snapshot the rounds that just ended. Never throws. */
export const finalizeEndedRounds = async () => {
  try {
    const challenges = await PartnerChallenge.find({ isActive: true, archivedAt: null });
    let made = 0;
    for (const c of challenges) made += await ensureRounds(c, { max: 3, source: 'job' });
    return made;
  } catch (error) {
    logger.error(`Challenge round snapshots failed: ${error.message}`);
    return 0;
  }
};

// ── Partner side ──

/** One challenge as the partner sees it: their progress, time left, reward. */
export const partnerItem = async (user, challenge, settings, now = new Date()) => {
  const win = periodWindow(challenge, now);
  if (!win) return null;
  const upcoming = win.start > now;
  const ended = win.end <= now;
  const [progress, awards] = await Promise.all([
    // `measure` gives the same numbers as measureMany for one partner, and shares this request's reads.
    upcoming ? { live: 0, delivered: 0 } : measure(user._id, challenge.metric, win.start, win.end, settings),
    ChallengeAward.find({ partner: user._id, challenge: challenge._id, periodKey: win.key }).select('level target status').lean(),
  ]);
  const levels = challenge.levels.map((lv, i) => ({
    target: lv.target,
    rewardType: lv.rewardType,
    value: lv.value,
    reached: progress.live >= lv.target,
    award: awards.find((a) => stepOf(challenge.levels, a) === i && a.status !== 'cancelled')?.status ?? null, // 'pending' | 'confirmed' | null
  }));
  const limited = challenge.budget?.cash != null || challenge.budget?.points != null;
  const next = levels.find((l) => !l.reached) ?? null;
  const goal = (next ?? levels.at(-1)).target;
  let state = 'notStarted';
  if (upcoming) state = 'upcoming';
  else if (!next) state = 'done';
  else if (progress.live >= CLOSE_SHARE * goal) state = 'close';
  else if (progress.live > 0) state = 'running';
  return {
    _id: challenge._id,
    nameAr: challenge.nameAr,
    nameEn: challenge.nameEn,
    descAr: challenge.descAr ?? '',
    descEn: challenge.descEn ?? '',
    period: challenge.period,
    metric: challenge.metric,
    exclusive: challenge.audience === 'some',
    levels,
    levelsReached: levels.filter((l) => l.reached).length,
    reward: levels[0],
    progress: progress.live,
    delivered: progress.delivered,
    goal,
    missing: next ? roundMoney(Math.max(0, goal - progress.live)) : 0,
    percent: Math.min(100, Math.round((progress.live / goal) * 100)),
    state,
    /** Its prizes ran out: what was won is paid, nothing new can be. */
    spent: limited ? isSpent(challenge, (await challengeSpend([challenge._id])).get(String(challenge._id))) : false,
    roundKey: win.key,
    startsAt: win.start,
    endsAt: win.end,
    secondsLeft: Math.max(0, Math.round((+win.end - +now) / 1000)),
    upcoming,
    ended,
  };
};

const winShape = (a) => ({
  _id: a._id,
  challenge: a.challenge ? { _id: a.challenge._id, nameAr: a.challenge.nameAr, nameEn: a.challenge.nameEn, period: a.challenge.period, metric: a.challenge.metric } : null,
  roundKey: a.periodKey,
  periodStart: a.periodStart,
  periodEnd: a.periodEnd,
  level: stepOf(a.challenge?.levels, a),
  levelCount: a.challenge?.levels?.length ?? null,
  target: a.target,
  rewardType: a.rewardType,
  value: a.value,
  status: a.status, // 'pending' = the orders are not all delivered yet · 'confirmed' = paid
  at: a.createdAt,
  paidAt: a.confirmedAt,
});

/** New wins since the partner last closed the dialog (first time: the last 7 days). */
export const winNotice = async (user) => {
  const since = user.partner?.challengeSeenAt ?? new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const filter = { partner: user._id, status: { $ne: 'cancelled' }, createdAt: { $gt: since } };
  const [count, latest] = await Promise.all([
    ChallengeAward.countDocuments(filter),
    ChallengeAward.findOne(filter).sort({ createdAt: -1 }).populate('challenge', 'nameAr nameEn period metric levels').lean(),
  ]);
  return count ? { count, latest: winShape(latest) } : null;
};

export const wonHistory = async (user, { page = 1, limit = 20 } = {}) => {
  const filter = { partner: user._id, status: { $ne: 'cancelled' } };
  const [rows, total, sums] = await Promise.all([
    ChallengeAward.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('challenge', 'nameAr nameEn period metric levels').lean(),
    ChallengeAward.countDocuments(filter),
    ChallengeAward.aggregate([{ $match: filter }, { $group: { _id: { type: '$rewardType', status: '$status' }, count: { $sum: 1 }, value: { $sum: '$value' } } }]),
  ]);
  const sum = (type, status) => sums.filter((s) => s._id.type === type && (!status || s._id.status === status)).reduce((n, s) => n + s.value, 0);
  return {
    rows: rows.map(winShape),
    page,
    limit,
    total,
    pages: Math.max(1, Math.ceil(total / limit)),
    totals: { count: total, cashPaid: roundMoney(sum('cash', 'confirmed')), cashPending: roundMoney(sum('cash', 'pending')), points: sum('points'), boosts: sums.filter((s) => s._id.type === 'boost').reduce((n, s) => n + s.count, 0) },
  };
};

// ── The win, told to the partner ──

/** Bell line (and a short email for non-daily challenges). Never throws. */
export const announceWin = async (partnerId, challenge, win, level) => {
  try {
    const [user, { notifyPartner }, { default: PartnerApplication }] = await Promise.all([
      User.findById(partnerId).select('name email partner.locale partner.emailPrefs').lean(),
      import('./notify.js'),
      import('../../models/PartnerApplication.js'),
    ]);
    if (!user) return;
    const lv = challenge.levels[level];
    const application = await PartnerApplication.findOne({ user: partnerId, status: 'approved' }).sort({ createdAt: -1 }).select('email').lean();
    const to = application?.email || (/@oauth\./i.test(user.email) ? '' : user.email);
    const locale = user.partner?.locale || 'ar';
    await notifyPartner('challengeWon', {
      userId: partnerId,
      to,
      prefs: user.partner?.emailPrefs,
      params: { challengeId: String(challenge._id), nameAr: challenge.nameAr, nameEn: challenge.nameEn, period: challenge.period, level, levelCount: challenge.levels.length, rewardType: lv.rewardType, value: lv.value },
      // A daily challenge can be won every day: the bell only.
      mail: challenge.period === 'day' ? {} : { locale, name: user.name, challenge: locale === 'en' ? challenge.nameEn : challenge.nameAr, rewardType: lv.rewardType, value: lv.value },
    });
    void win;
  } catch (error) {
    logger.error(`Challenge win notice failed: ${error.message}`);
  }
};
