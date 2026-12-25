// src/controllers/partners/challenges.controller.js
//
// Phase 3: challenges. The team's side (list with live stats, create / edit / pause / remove, the
// live ranking, past rounds and their Excel) and the partner's side (active, won, one challenge,
// the "you won" dialog). Cash amounts paid are only returned to admins who can read `partnerPayouts`.
import ExcelJS from 'exceljs';
import asyncHandler from 'express-async-handler';
import ChallengeAward from '../../models/ChallengeAward.js';
import ChallengeRound from '../../models/ChallengeRound.js';
import PartnerChallenge from '../../models/PartnerChallenge.js';
import User from '../../models/User.js';
import { describeIdle, hideEarned, idleOfRound, leadersFor, roundsOfPartner } from '../../services/partners/challengePeople.js';
import { ensureRounds, partnerItem, partnerPool, eligiblePartners, rankRound, rankingWithAwards, roundRewards, winNotice, wonHistory } from '../../services/partners/challenges.js';
import { challengeSpend, isSpent } from '../../services/partners/budget.js';
import { partnerRefs } from '../../services/partners/campaigns/index.js';
import { contestForPartner } from '../../services/partners/contest.js';
import { notifyTeam } from '../../services/partners/content/content.js';
import { isDemoPartner, realPartners } from '../../services/partners/demo.js';
import { addSheet } from '../../services/partners/excel.js';
import { canDecidePayouts, canSeePartnerMoney } from '../../services/partners/permissions.js';
import { challengesFor, evaluatePartner, getPartnerSettings, isPartner, periodWindow, roundMoney } from '../../services/partners/program.js';
import { monthOf, withTierNames } from '../../services/partners/levels.js';
import { stepOf } from '../../services/partners/prizes.js';
import { oid, pick } from '../../services/partners/shared.js';
import { effectiveTabs } from '../../services/partners/view.js';
import { diffFields, recordAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';

const FIELDS = ['nameAr', 'nameEn', 'descAr', 'descEn', 'rules', 'period', 'metric', 'levels', 'audience', 'partners', 'startsAt', 'endsAt', 'isActive', 'sortOrder', 'budget'];
/** What decides how much a challenge can cost: changing it needs the approval again. */
const COSTLY = ['period', 'metric', 'levels', 'audience', 'partners', 'startsAt', 'endsAt'];
const PERIOD_ORDER = { day: 0, week: 1, month: 2, range: 3 };

const statusOf = (c, now) => {
  if (c.approval?.state === 'waiting') return 'waiting';
  if (!c.isActive) return 'paused';
  if (c.period === 'range') {
    if (c.startsAt > now) return 'upcoming';
    if (c.endsAt <= now) return 'ended';
  }
  return 'running';
};

const definition = (c) => ({
  _id: c._id,
  nameAr: c.nameAr,
  nameEn: c.nameEn,
  descAr: c.descAr ?? '',
  descEn: c.descEn ?? '',
  rules: (c.rules ?? []).map((r) => ({ ar: r.ar, en: r.en })),
  period: c.period,
  metric: c.metric,
  levels: c.levels.map((l) => ({ target: l.target, rewardType: l.rewardType, value: l.value })),
  audience: c.audience,
  partners: (c.partners ?? []).map((p) => (p?._id ? { _id: p._id, name: p.name, code: p.referralCode ?? null } : { _id: p })),
  startsAt: c.startsAt,
  endsAt: c.endsAt,
  isActive: c.isActive,
  approval: c.approval ? { state: c.approval.state, askedAt: c.approval.askedAt, note: c.approval.note } : null,
  sortOrder: c.sortOrder,
  createdAt: c.createdAt,
});

const roundView = (win, now) => ({ key: win.key, start: win.start, end: win.end, secondsLeft: Math.max(0, Math.round((+win.end - +now) / 1000)), upcoming: win.start > now, ended: win.end <= now });

/** What one partner gets when they reach every step. */
const perPartner = (c, type) => c.levels.filter((l) => l.rewardType === type).reduce((n, l) => n + l.value, 0);

// ── Admin: the list, and one challenge ──

const NO_STATS = { eligible: 0, joined: 0, reached: 0, close: 0, notStarted: 0 };

/** Challenges as the team sees them, each with its round of now: { items, rowsOf: Map(id → ranked rows) }. */
const hubItems = async (list, { money, now, pool, settings }) => {
  const ids = list.map((c) => c._id);
  const wins = new Map(list.map((c) => [String(c._id), periodWindow(c, now)]));
  const [rewards, spend, totals] = await Promise.all([
    roundRewards(ids, [...wins.values()].filter(Boolean).map((w) => w.key), { money }),
    challengeSpend(ids),
    ChallengeAward.aggregate([
      { $match: { ...(await realPartners()), challenge: { $in: ids }, status: { $in: ['pending', 'confirmed'] } } },
      { $group: { _id: '$challenge', awards: { $sum: 1 }, paid: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'confirmed'] }, { $eq: ['$rewardType', 'cash'] }] }, '$value', 0] } } } },
    ]),
  ]);
  const items = [];
  const rowsOf = new Map();
  for (const c of list) {
    const used = spend.get(String(c._id));
    const win = wins.get(String(c._id));
    const users = await eligiblePartners(c, pool);
    const { rows, stats } = win && !c.archivedAt ? await rankRound(c, win, { settings, users, upcoming: win.start > now }) : { rows: [], stats: { ...NO_STATS, eligible: users.length, notStarted: users.length } };
    rowsOf.set(String(c._id), rows);
    const t = totals.find((x) => String(x._id) === String(c._id));
    items.push({
      ...definition(c),
      removed: Boolean(c.archivedAt),
      status: c.archivedAt ? 'ended' : statusOf(c, now),
      round: win ? roundView(win, now) : null,
      stats,
      top3: rows.filter((r) => r.rank && r.rank <= 3).map(({ partner, name, avatar, rank, value }) => ({ partner, name, avatar, rank, value })),
      rewards: win ? rewards.get(c._id, win.key) : null,
      totals: { awards: t?.awards ?? 0, ...(money ? { paid: roundMoney(t?.paid ?? 0) } : {}) },
      hiddenFor: c.audience === 'all' ? pool.length - users.length : 0,
      ...(money ? { maxCost: roundMoney(stats.eligible * perPartner(c, 'cash')), maxPoints: stats.eligible * perPartner(c, 'points'), budget: { cash: c.budget?.cash ?? null, points: c.budget?.points ?? null }, used } : {}),
      spent: isSpent(c, used),
    });
  }
  return { items, rowsOf };
};

/** Removed challenges that left results behind, the latest first. */
const removedChallenges = async () => {
  const list = await PartnerChallenge.find({ archivedAt: { $ne: null } }).select('nameAr nameEn period metric levels archivedAt').sort({ archivedAt: -1 }).lean();
  if (!list.length) return [];
  const rounds = await ChallengeRound.aggregate([
    { $match: { challenge: { $in: list.map((c) => c._id) }, joined: { $gt: 0 } } },
    { $group: { _id: '$challenge', rounds: { $sum: 1 }, last: { $max: '$periodEnd' } } },
  ]);
  const of = new Map(rounds.map((r) => [String(r._id), r]));
  return list
    .filter((c) => of.has(String(c._id)))
    .map((c) => ({ _id: c._id, nameAr: c.nameAr, nameEn: c.nameEn, period: c.period, metric: c.metric, levels: c.levels.map((l) => ({ target: l.target, rewardType: l.rewardType, value: l.value })), rounds: of.get(String(c._id)).rounds, last: of.get(String(c._id)).last }));
};

/** @route GET /api/v1/partners/challenge-hub */
export const hubList = asyncHandler(async (req, res) => {
  const money = canSeePartnerMoney(req);
  const now = new Date();
  const month = monthOf(now);
  const real = await realPartners();
  const [list, pool, settings, spent, removed] = await Promise.all([
    PartnerChallenge.find({ archivedAt: null }).populate('partners', 'name referralCode').sort({ isActive: -1, sortOrder: 1, createdAt: -1 }).lean(),
    partnerPool(),
    getPartnerSettings(),
    money ? ChallengeAward.aggregate([{ $match: { ...real, status: 'confirmed', confirmedAt: { $gte: month.start, $lt: month.end } } }, { $group: { _id: '$rewardType', value: { $sum: '$value' } } }]) : [],
    removedChallenges(),
  ]);
  const { items } = await hubItems(list, { money, now, pool, settings });
  const live = items.filter((c) => c.status === 'running');
  const winners = live.length ? await ChallengeAward.distinct('partner', { ...real, status: { $ne: 'cancelled' }, $or: live.map((c) => ({ challenge: c._id, periodKey: c.round.key })) }) : [];
  const paid = (type) => roundMoney(spent.find((s) => s._id === type)?.value ?? 0);
  sendResponse(res, { message: 'Challenges', data: { money, activePartners: pool.length, winners: winners.length, ...(money ? { month: { cash: paid('cash'), points: paid('points') } } : {}), challenges: items, removed } });
});

/** What each partner got in one round. */
const roundAwards = (challenge, periodKey) => ChallengeAward.find({ challenge, periodKey }).select('partner level rewardType value status').sort({ level: 1 }).lean();

/** @route GET /api/v1/partners/challenge-hub/:id — one challenge: its round of now, who hasn't started, and its best partners. A removed one keeps its history. */
export const hubDetail = asyncHandler(async (req, res) => {
  const money = canSeePartnerMoney(req);
  const now = new Date();
  const doc = await PartnerChallenge.findById(req.params.id).populate('partners', 'name referralCode');
  if (!doc) throw new ApiError('Challenge not found', 404);
  if (doc.isActive && !doc.archivedAt) await ensureRounds(doc, { source: 'lazy' });
  const challenge = doc.toObject();
  const [pool, settings, leaders, rounds] = await Promise.all([partnerPool(), getPartnerSettings(), leadersFor(doc._id), ChallengeRound.countDocuments({ challenge: doc._id })]);
  const { items, rowsOf } = await hubItems([challenge], { money, now, pool, settings });
  const [item] = items;
  const rows = rowsOf.get(String(doc._id));
  const started = rows.filter((r) => r.value > 0);
  const [awards, idle] = await Promise.all([item.round ? roundAwards(doc._id, item.round.key) : [], describeIdle(rows.filter((r) => !(r.value > 0)), leaders)]);
  const avatars = new Map(pool.map((u) => [String(u._id), u]));
  sendResponse(res, {
    message: 'Challenge',
    data: {
      money,
      activePartners: pool.length,
      challenge: item,
      rows: withTierNames(rankingWithAwards(started, awards, { money }), settings),
      idle: withTierNames(idle, settings),
      leaders: withTierNames(leaders.map((l) => ({ ...(money ? l : hideEarned(l)), avatar: avatars.get(String(l.partner))?.avatar || '', tier: avatars.get(String(l.partner))?.partner?.tier ?? null })), settings),
      rounds,
    },
  });
});

/** @route GET /api/v1/partners/challenge-hub/:id/partners/:partner — one partner in one challenge, for the side panel. */
export const hubPartner = asyncHandler(async (req, res) => {
  const money = canSeePartnerMoney(req);
  const [challenge, user, refs] = await Promise.all([
    PartnerChallenge.findById(req.params.id).select('_id metric').lean(),
    User.findById(req.params.partner).select('avatar partner.since').lean(),
    partnerRefs([req.params.partner]),
  ]);
  const ref = refs.get(req.params.partner);
  if (!challenge || !user || !ref) throw new ApiError('Not found', 404);
  const [leaders, rounds] = await Promise.all([leadersFor(challenge._id), roundsOfPartner(challenge._id, user._id, { money })]);
  const mine = leaders.find((l) => String(l.partner) === String(user._id)) ?? null;
  sendResponse(res, {
    message: 'Partner in the challenge',
    data: { money, partner: { ...ref, avatar: user.avatar || '', since: user.partner?.since ?? null }, record: mine && !money ? hideEarned(mine) : mine, rounds },
  });
});

// ── Admin: create / edit / pause / remove ──

const checkAudience = (body, current) => {
  const audience = body.audience ?? current?.audience ?? 'all';
  const partners = body.partners ?? current?.partners ?? [];
  if (audience === 'some' && !partners.length) throw new ApiError('Choose at least one partner', 400, { code: 'NO_PARTNERS' });
};

const log = (req, action, c, summary, changes = null) =>
  recordAdminActivity(req, { tab: 'partners', action, resourceType: 'partnerChallenge', resourceId: c._id, resourceLabel: c.nameEn, summary, changes });

/** What an approval covers, for comparing and for the activity log. */
const terms = (c) => ({
  period: c.period,
  metric: c.metric,
  levels: c.levels.map((l) => `${l.target}: ${l.value} ${l.rewardType}`).join(', '),
  audience: c.audience,
  partners: c.audience === 'some' ? c.partners.map(String).sort().join(', ') : '',
  startsAt: c.startsAt ? new Date(c.startsAt).toISOString() : null,
  endsAt: c.endsAt ? new Date(c.endsAt).toISOString() : null,
});
const budgetTerms = (c) => ({ budgetCash: c.budget?.cash ?? null, budgetPoints: c.budget?.points ?? null });

const waiting = (req) => ({ state: 'waiting', askedBy: req.user._id, askedAt: new Date() });
const approved = (req, was) => ({ state: 'approved', askedBy: was?.askedBy ?? null, askedAt: was?.askedAt ?? null, by: req.user._id, at: new Date() });
const tellApprovers = (req, c) => {
  void notifyTeam(`تحدي مستني اعتماد: ${c.nameAr}`, [`${req.user.name} جهّز تحدي «${c.nameAr}» ومستني اعتمادك قبل ما يظهر للشركاء.`], { path: '/partners/work-review', permission: 'partnerPayouts' });
};

/** @route POST /api/v1/partners/challenge-hub — one modal payload. */
export const hubCreate = asyncHandler(async (req, res) => {
  checkAudience(req.body);
  const may = canDecidePayouts(req);
  const fields = pick(req.body, FIELDS);
  if (!may) delete fields.budget;
  const live = fields.isActive !== false;
  const challenge = await PartnerChallenge.create({ ...fields, createdBy: req.user._id, isActive: live && may, approval: !live ? null : may ? approved(req) : waiting(req) });
  if (live && !may) tellApprovers(req, challenge);
  log(req, 'create', challenge, `Created partner challenge "${challenge.nameEn}"`, diffFields({}, { ...terms(challenge), ...budgetTerms(challenge) }));
  sendResponse(res, { statusCode: 201, message: 'Challenge created', data: definition(challenge) });
});

/** Was this challenge, as it is, already agreed to? The ones running since before approvals count as agreed. */
const isApproved = (c, live = c.isActive) => c.approval?.state === 'approved' || (!c.approval && live);

/** @route PUT /api/v1/partners/challenge-hub/:id — edits count from now; awards already given keep their numbers. */
export const hubUpdate = asyncHandler(async (req, res) => {
  const challenge = await PartnerChallenge.findOne({ _id: req.params.id, archivedAt: null });
  if (!challenge) throw new ApiError('Challenge not found', 404);
  checkAudience(req.body, challenge);
  // The prizes already given were counted this way; another way could cancel them. A copy starts clean.
  const moved = ['metric', 'period'].some((k) => req.body[k] !== undefined && req.body[k] !== challenge[k]);
  if (moved && (await ChallengeAward.exists({ challenge: challenge._id, status: { $ne: 'cancelled' } }))) {
    throw new ApiError('Someone already won this challenge. Copy it to change what it counts or how often it repeats', 409, { code: 'CHALLENGE_WON' });
  }
  const may = canDecidePayouts(req);
  const before = { ...terms(challenge), ...budgetTerms(challenge) };
  const wasLive = challenge.isActive;
  const fields = pick(req.body, may ? FIELDS : FIELDS.filter((k) => k !== 'budget'));
  // Raised or not, the next prize checks the budget again.
  if (fields.budget) fields.budget = { cash: fields.budget.cash ?? null, points: fields.budget.points ?? null, fullAt: null };
  challenge.set(fields);
  const costly = COSTLY.some((k) => fields[k] !== undefined) && diffFields(before, { ...terms(challenge), ...budgetTerms(challenge) }) !== null;
  const wasWaiting = challenge.approval?.state === 'waiting';
  const wants = fields.isActive ?? (wasLive || wasWaiting);
  if (may) {
    if (wants) challenge.approval = wasLive && !costly ? challenge.approval : approved(req, challenge.approval);
    else if (wasWaiting) challenge.approval = null;
    challenge.isActive = wants;
  } else if (wants && (costly || !isApproved(challenge, wasLive))) {
    // It stops until someone who approves money agrees. What partners already won stays theirs.
    challenge.isActive = false;
    challenge.approval = waiting(req);
  } else if (costly) challenge.approval = null;
  await challenge.save();
  if (!may && challenge.approval?.state === 'waiting' && !wasWaiting) tellApprovers(req, challenge);
  log(req, 'update', challenge, `Updated partner challenge "${challenge.nameEn}"`, diffFields(before, { ...terms(challenge), ...budgetTerms(challenge) }));
  sendResponse(res, { message: 'Challenge updated', data: definition(challenge) });
});

/** @route POST /api/v1/partners/challenge-hub/:id/pause { paused } */
export const hubPause = asyncHandler(async (req, res) => {
  const challenge = await PartnerChallenge.findOne({ _id: req.params.id, archivedAt: null });
  if (!challenge) throw new ApiError('Challenge not found', 404);
  const may = canDecidePayouts(req);
  const { paused } = req.body;
  if (paused) {
    // Paused by the team, or sent back by whoever approves, with what to change.
    if (challenge.approval?.state === 'waiting') challenge.approval = may ? { ...approved(req, challenge.approval), state: 'returned', note: String(req.body.note ?? '').slice(0, 300) } : null;
    // It was running since before approvals: pausing keeps it agreed.
    else if (!challenge.approval && challenge.isActive) challenge.approval = { state: 'approved', at: new Date() };
    challenge.isActive = false;
  } else if (may || isApproved(challenge)) {
    if (may) challenge.approval = approved(req, challenge.approval);
    challenge.isActive = true;
  } else {
    if (challenge.approval?.state === 'waiting') throw new ApiError('This challenge waits for approval', 409, { code: 'IN_REVIEW' });
    challenge.approval = waiting(req);
    tellApprovers(req, challenge);
  }
  await challenge.save();
  const asked = challenge.approval?.state === 'waiting';
  log(req, 'update', challenge, `${paused ? 'Paused' : asked ? 'Sent for approval' : 'Started'} partner challenge "${challenge.nameEn}"`);
  sendResponse(res, { message: paused ? 'Challenge paused' : asked ? 'Sent for approval' : 'Challenge resumed', data: definition(challenge) });
});

/** @route PUT /api/v1/partners/challenge-hub/:id/budget { cash?, points? } */
export const setChallengeBudget = asyncHandler(async (req, res) => {
  const challenge = await PartnerChallenge.findOne({ _id: req.params.id, archivedAt: null });
  if (!challenge) throw new ApiError('Challenge not found', 404);
  const before = budgetTerms(challenge);
  const { cash = null, points = null } = req.body;
  challenge.budget = { cash, points, fullAt: null };
  await challenge.save();
  log(req, 'update', challenge, `Changed the budget of partner challenge "${challenge.nameEn}"`, diffFields(before, budgetTerms(challenge)));
  sendResponse(res, { message: 'Budget saved', data: definition(challenge) });
});

/** @route DELETE /api/v1/partners/challenge-hub/:id — one that already paid someone is archived (history stays). */
export const hubRemove = asyncHandler(async (req, res) => {
  const challenge = await PartnerChallenge.findOne({ _id: req.params.id, archivedAt: null });
  if (!challenge) throw new ApiError('Challenge not found', 404);
  const used = (await ChallengeAward.exists({ challenge: challenge._id })) || (await ChallengeRound.exists({ challenge: challenge._id }));
  if (used) {
    challenge.isActive = false;
    challenge.archivedAt = new Date();
    await challenge.save();
  } else {
    await challenge.deleteOne();
  }
  log(req, 'delete', challenge, used ? `Archived partner challenge "${challenge.nameEn}"` : `Deleted partner challenge "${challenge.nameEn}"`);
  sendResponse(res, { message: used ? 'Challenge archived' : 'Challenge deleted', data: { archived: Boolean(used) } });
});

// ── Admin: past rounds ──

const roundSummary = (r, rewards) => ({
  _id: r._id,
  challenge: { _id: r.challenge, nameAr: r.name?.ar, nameEn: r.name?.en, period: r.period, metric: r.metric },
  roundKey: r.periodKey,
  start: r.periodStart,
  end: r.periodEnd,
  stats: { eligible: r.eligible, joined: r.joined, reached: r.reached, close: r.close, notStarted: r.notStarted },
  first: r.first ?? null,
  top3: (r.ranking ?? []).slice(0, 3).map((p) => ({ partner: p.partner, name: p.name, rank: p.rank, value: p.value, status: p.status })),
  rewards: rewards.get(r.challenge, r.periodKey),
});

/** Every challenge that has a finished round, the latest first. A removed one keeps its history, so it stays in the list. */
const roundChallenges = async () => {
  const [list, kept] = await Promise.all([
    ChallengeRound.aggregate([
      { $sort: { periodEnd: -1 } },
      { $group: { _id: '$challenge', nameAr: { $first: '$name.ar' }, nameEn: { $first: '$name.en' }, period: { $first: '$period' }, last: { $first: '$periodEnd' } } },
      { $sort: { last: -1, _id: 1 } },
    ]),
    PartnerChallenge.distinct('_id', { archivedAt: null }),
  ]);
  const live = new Set(kept.map(String));
  return list.map(({ _id, nameAr, nameEn, period }) => ({ _id, nameAr, nameEn, period, removed: !live.has(String(_id)) }));
};

/** @route GET /api/v1/partners/challenge-hub/rounds?challenge=&period=&empty=&page=1&limit=20 — rounds someone joined, or with `empty=true` the ones nobody did. */
export const hubRounds = asyncHandler(async (req, res) => {
  const money = canSeePartnerMoney(req);
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const toEnsure = await PartnerChallenge.find({ archivedAt: null, isActive: true, ...(req.query.challenge ? { _id: req.query.challenge } : {}) });
  for (const c of toEnsure) await ensureRounds(c, { source: 'lazy' });
  const scope = { ...(req.query.challenge ? { challenge: oid(req.query.challenge) } : {}), ...(req.query.period ? { period: req.query.period } : {}) };
  const filter = { ...scope, joined: req.query.empty === 'true' ? 0 : { $gt: 0 } };

  const [rows, total, empty, challenges] = await Promise.all([
    ChallengeRound.find(filter).select({ ranking: { $slice: 3 }, idle: 0 }).sort({ periodEnd: -1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
    ChallengeRound.countDocuments(filter),
    ChallengeRound.countDocuments({ ...scope, joined: 0 }),
    roundChallenges(),
  ]);
  const rewards = await roundRewards([...new Set(rows.map((r) => String(r.challenge)))], [...new Set(rows.map((r) => r.periodKey))], { money });
  sendResponse(res, {
    message: 'Past rounds',
    data: { money, rows: rows.map((r) => roundSummary(r, rewards)), challenges, empty },
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  });
});

const loadRound = async (id) => {
  const round = await ChallengeRound.findById(id).lean();
  if (!round) throw new ApiError('Round not found', 404);
  return round;
};

/** The round of the same challenge before or after this one, skipping those nobody joined. */
const neighbour = (round, after) =>
  ChallengeRound.findOne({ challenge: round.challenge, joined: { $gt: 0 }, periodStart: after ? { $gt: round.periodStart } : { $lt: round.periodStart } })
    .sort({ periodStart: after ? 1 : -1 })
    .select('_id')
    .lean();

/** @route GET /api/v1/partners/challenge-hub/rounds/:id — the final ranking, with what each partner got and where it stands. */
export const hubRoundDetail = asyncHandler(async (req, res) => {
  const money = canSeePartnerMoney(req);
  const round = await loadRound(req.params.id);
  const [rewards, awards, previous, next, challenge, leaders, settings] = await Promise.all([
    roundRewards([round.challenge], [round.periodKey], { money }),
    roundAwards(round.challenge, round.periodKey),
    neighbour(round, false),
    neighbour(round, true),
    PartnerChallenge.findById(round.challenge).select('audience partners').lean(),
    leadersFor(round.challenge),
    getPartnerSettings(),
  ]);
  const idle = await idleOfRound(round, challenge);
  const users = new Map((await User.find({ _id: { $in: round.ranking.map((r) => r.partner) } }).select('avatar partner.tier').lean()).map((u) => [String(u._id), u]));
  const people = round.ranking.map((r) => ({ ...r, avatar: users.get(String(r.partner))?.avatar || '', tier: users.get(String(r.partner))?.partner?.tier ?? null }));
  sendResponse(res, {
    message: 'Round',
    data: {
      money,
      ...roundSummary(round, rewards),
      levels: round.levels,
      ranking: withTierNames(rankingWithAwards(people, awards, { money }), settings),
      idle: withTierNames(await describeIdle(idle.rows, leaders), settings),
      /** false = worked out from today's partners: the round was saved before names were kept. */
      idleExact: idle.exact,
      previous: previous?._id ?? null,
      next: next?._id ?? null,
    },
  });
});

const ROUND_DATE = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', year: 'numeric' });
const STATE_AR = { reached: 'وصل', close: 'قرّب', started: 'بدأ' };

/** @route GET /api/v1/partners/challenge-hub/rounds/:id/export — the final ranking as .xlsx */
export const hubRoundExport = asyncHandler(async (req, res) => {
  const money = canSeePartnerMoney(req);
  const round = await loadRound(req.params.id);
  const rewards = (await roundRewards([round.challenge], [round.periodKey], { money })).get(round.challenge, round.periodKey);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Oxxila';
  wb.created = new Date();
  const span = `${ROUND_DATE.format(round.periodStart)} → ${ROUND_DATE.format(new Date(+round.periodEnd - 1))}`;
  const title = `${round.name?.ar || round.name?.en} · ${span}`;
  const unit = { orders: 'طلب', sales: 'ج.م', newCustomers: 'عميل جديد', content: 'محتوى' }[round.metric] ?? '';
  addSheet(
    wb,
    'الترتيب النهائي',
    title,
    `شاركوا ${round.joined} · وصلوا ${round.reached} · قرّبوا ${round.close} · ما بدأوش ${round.notStarted}`,
    [
      { key: 'rank', header: 'الترتيب', width: 9 },
      { key: 'name', header: 'الشريك', width: 26 },
      { key: 'code', header: 'الكود', width: 14 },
      { key: 'value', header: `وصل لـ (${unit})`, width: 14 },
      { key: 'goal', header: 'الهدف', width: 10 },
      { key: 'levels', header: 'الدرجات اللي وصلها', width: 16 },
      { key: 'state', header: 'الحالة', width: 12 },
    ],
    round.ranking.map((r) => ({ rank: r.rank, name: r.name, code: r.code ?? '', value: r.value, goal: r.goal, levels: r.levelsReached, state: STATE_AR[r.status] ?? '' }))
  );
  addSheet(
    wb,
    'ملخص الجولة',
    title,
    'ملخص',
    [
      { key: 'k', header: 'البند', width: 30 },
      { key: 'v', header: 'القيمة', width: 18 },
    ],
    [
      { k: 'شركاء مؤهلين', v: round.eligible },
      { k: 'شاركوا', v: round.joined },
      { k: 'وصلوا', v: round.reached },
      { k: 'قرّبوا', v: round.close },
      { k: 'ما بدأوش', v: round.notStarted },
      { k: 'الأول', v: round.first ? `${round.first.name} (${round.first.value})` : '—' },
      { k: 'مكافآت اتسجلت', v: rewards.awards },
      { k: 'منها مستنية التوصيل', v: rewards.pending },
      ...(money ? [{ k: 'فلوس اتسجلت (ج.م)', v: rewards.cash }, { k: 'نقاط اتسجلت', v: rewards.points }] : []),
    ]
  );
  const name = `challenge-${round.periodKey}-${String(round.challenge).slice(-5)}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  await wb.xlsx.write(res);
  res.end();
});

// ── Partner ──

/** Active partners only, and only when the challenges tab is open for them. */
export const requireChallengesTab = asyncHandler(async (req, res, next) => {
  if (!isPartner(req.user)) throw new ApiError('This account is not a partner', 403, { code: 'NOT_PARTNER' });
  const settings = await getPartnerSettings();
  if (!effectiveTabs(req.user, settings).challenges) throw new ApiError('Challenges are not open for you', 403, { code: 'TAB_HIDDEN' });
  req.partnerSettings = settings;
  next();
});

/** @route GET /api/v1/partners/me/challenges — the ones running now, grouped by the client. */
export const myChallenges = asyncHandler(async (req, res) => {
  const { user, partnerSettings: settings } = req;
  await evaluatePartner(user._id, { user });
  const now = new Date();
  const list = await challengesFor(user);
  const items = (await Promise.all(list.map((c) => partnerItem(user, c, settings, now)))).filter((i) => i && !(i.period === 'range' && i.ended));
  items.sort((a, b) => PERIOD_ORDER[a.period] - PERIOD_ORDER[b.period]);
  const [win, won, contest] = await Promise.all([winNotice(user), ChallengeAward.countDocuments({ partner: user._id, status: { $ne: 'cancelled' } }), contestForPartner(user, settings, now)]);
  sendResponse(res, { message: 'Challenges', data: { active: items, wonCount: won, win, contest } });
});

/** @route GET /api/v1/partners/me/challenges/won?page=1&limit=20 */
export const myWon = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const { rows, totals, ...pagination } = await wonHistory(req.user, { page, limit });
  sendResponse(res, { message: 'Won challenges', data: { rows, totals }, pagination });
});

/** "Sara A." — other partners are shown by first name and initial only, never their code. */
const shortName = (name) => {
  const [first = '', last = ''] = String(name || '').trim().split(/\s+/);
  return last ? `${first} ${last[0]}.` : first;
};

/** The partner's place in the current round: top 10 of those who started, plus their own row. */
const partnerRanking = async (user, challenge) => {
  const now = new Date();
  const win = periodWindow(challenge, now);
  if (!win || win.start > now) return null;
  const users = await eligiblePartners(challenge);
  // Sample partners are in nobody's ranking but their own.
  if (!users.some((u) => String(u._id) === String(user._id)) && (await isDemoPartner(user._id))) users.push(user);
  const { rows } = await rankRound(challenge, win, { users });
  const joined = rows.filter((r) => r.rank);
  const view = (r) => ({ rank: r.rank, name: shortName(r.name), value: r.value, me: String(r.partner) === String(user._id) });
  const meRow = joined.find((r) => String(r.partner) === String(user._id));
  return {
    total: joined.length,
    me: meRow ? { rank: meRow.rank, value: meRow.value } : null,
    top: joined.slice(0, 10).map(view),
    mine: meRow && meRow.rank > 10 ? view(meRow) : null,
  };
};

/** @route GET /api/v1/partners/me/challenges/:id */
export const myChallenge = asyncHandler(async (req, res) => {
  const { user, partnerSettings: settings } = req;
  await evaluatePartner(user._id, { user });
  const mine = (await challengesFor(user)).find((c) => String(c._id) === req.params.id);
  const history = await ChallengeAward.find({ partner: user._id, challenge: req.params.id, status: { $ne: 'cancelled' } })
    .sort({ createdAt: -1 })
    .limit(10)
    .populate('challenge', 'nameAr nameEn period metric levels')
    .lean();
  const challenge = mine ?? (history.length ? await PartnerChallenge.findById(req.params.id).lean() : null);
  if (!challenge) throw new ApiError('Challenge not found', 404);
  const item = await partnerItem(user, challenge, settings, new Date());
  const code = (await User.findById(user._id).select('referralCode').lean())?.referralCode ?? null;
  const ranking = mine && !item.ended ? await partnerRanking(user, challenge) : null;
  sendResponse(res, {
    message: 'Challenge',
    data: {
      ...item,
      ranking,
      open: Boolean(mine) && !item.ended,
      rules: (challenge.rules ?? []).map((r) => ({ ar: r.ar, en: r.en })),
      code,
      history: history.map((a) => ({ _id: a._id, roundKey: a.periodKey, periodStart: a.periodStart, periodEnd: a.periodEnd, level: stepOf(a.challenge?.levels, a), rewardType: a.rewardType, value: a.value, status: a.status, at: a.createdAt, paidAt: a.confirmedAt })),
    },
  });
});

/** @route POST /api/v1/partners/me/challenges/seen — the partner closed the "you won" dialog. */
export const markWinSeen = asyncHandler(async (req, res) => {
  await User.updateOne({ _id: req.user._id }, { $set: { 'partner.challengeSeenAt': new Date() } }, { timestamps: false });
  sendResponse(res, { message: 'Saved' });
});
