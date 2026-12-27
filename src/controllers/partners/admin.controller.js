// src/controllers/partners/admin.controller.js
//
// The programme team's side of phase 2: overview, the partner directory and page, stopping a
// partner, levels settings with an impact preview, "what they see", and messages. Money (balances,
// commissions, withdrawals, payout accounts) is only returned to admins who can read `partnerPayouts`.
import crypto from 'crypto';
import asyncHandler from 'express-async-handler';
import ChallengeAward from '../../models/ChallengeAward.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import Coupon from '../../models/Coupon.js';
import { HUB_FEATURES, HUB_FEATURE_STATES } from '../../models/LoyaltySettings.js';
import PartnerApplication from '../../models/PartnerApplication.js';
import PartnerEmail from '../../models/PartnerEmail.js';
import PartnerGroup from '../../models/PartnerGroup.js';
import PartnerNotification from '../../models/PartnerNotification.js';
import User from '../../models/User.js';
import WithdrawalRequest from '../../models/WithdrawalRequest.js';
import { contactEmail } from '../../services/partners/access.js';
import { overviewContent } from '../../services/partners/content/counts.js';
import { ownPostsMany } from '../../services/partners/content/challengeMetric.js';
import { commitment, commitmentMany, recentTasks } from '../../services/partners/content/delivery.js';
import { missingAccounts } from '../../services/partners/accounts.js';
import { buildAccount, buildHome, buildLevels, buildMoney, monthlyDelivered, reviewOf, rowState } from '../../services/partners/dashboard.js';
import { demoPartnerIds, isDemoPartner, realPartners } from '../../services/partners/demo.js';
import { lowMarginFilter } from '../../services/partners/caps.js';
import { LIVE_SALE, NET_BASE } from '../../services/partners/ledger.js';
import { casesOf, countCases } from '../../services/partners/risk.js';
import { trackingOf } from '../../services/partners/tracking.js';
import { WITH_CUSTOMER } from '../../services/partners/sources.js';
import { deliveredSalesByPartner, endOfNextMonth, evaluateTier, levelStatus, monthOf, nearCounts, previousMonthOf, sortedTiers, tierForSales, tierIndex } from '../../services/partners/levels.js';
import { membersOf } from '../../services/partners/groups.js';
import { batchCounts, minutesLeft, shownStatus } from '../../services/partners/mailQueue.js';
import { DEFAULT_BUTTON_LABEL, messageRow, normalizeButton, personalize } from '../../services/partners/messages.js';
import { notifyPartner } from '../../services/partners/notify.js';
import { methodView } from '../../services/partners/payouts.js';
import { canSeePartnerContent, canSeePartnerMoney } from '../../services/partners/permissions.js';
import { OPEN_WITHDRAWAL, applyPartnerDiscount, baseRateFor, cairoMidnight, cairoParts, getPartnerSettings, isPartner, partnerBalance, planRate, roundMoney } from '../../services/partners/program.js';
import { DAY, escapeRegex, oid, orderRef } from '../../services/partners/shared.js';
import { SEGMENTS, countSegments, inSegment, segmentFacts, segmentsOf } from '../../services/partners/segments.js';
import { effectiveTabs, ownTabChoices } from '../../services/partners/view.js';
import { diffFields, recordAdminActivity, saveAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';

const tierView = (t) => (t ? { key: t.key, nameAr: t.nameAr, nameEn: t.nameEn } : null);
const cairoDay = (date) => new Date(date).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });

/** The partners we count: active ones. A stopped partner is listed separately. */
const ACTIVE = { 'partner.isPartner': true };

// ── Overview ──

const PERIODS = ['today', '7d', 'month', '90d'];

/** The window and the one before it to compare with (for a month: last month up to the same day). */
const periodRange = (period, now = new Date()) => {
  const { y, m, d } = cairoParts(now);
  const today = cairoMidnight(y, m, d);
  if (period === 'today') {
    const start = today;
    const prevStart = cairoMidnight(y, m, d - 1);
    return { start, end: now, prevStart, prevEnd: new Date(Math.min(+prevStart + (+now - +start), +start)) };
  }
  if (period === 'month') {
    const month = monthOf(now);
    const prevMonth = previousMonthOf(now);
    return { start: month.start, end: now, prevStart: prevMonth.start, prevEnd: new Date(Math.min(+prevMonth.start + (+now - +month.start), +prevMonth.end)) };
  }
  const days = period === '90d' ? 90 : 7;
  const start = cairoMidnight(y, m, d - (days - 1));
  const prevStart = cairoMidnight(y, m, d - (days * 2 - 1));
  return { start, end: now, prevStart, prevEnd: start };
};

const salesSeries = async (real, start, end, length = null) => {
  const rows = await CommissionTransaction.aggregate([
    { $match: { ...real, ...LIVE_SALE, createdAt: { $gte: start, $lt: end } } },
    { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Africa/Cairo' } }, sales: { $sum: NET_BASE }, orders: { $sum: 1 } } },
  ]);
  const by = new Map(rows.map((r) => [r._id, r]));
  const out = [];
  const days = length ?? Math.max(1, Math.ceil((+end - +start) / DAY));
  for (let i = 0; i < days; i += 1) {
    const date = cairoDay(+start + i * DAY + DAY / 2);
    out.push({ date, sales: roundMoney(by.get(date)?.sales ?? 0), orders: by.get(date)?.orders ?? 0 });
  }
  return out;
};

const windowTotals = async (real, start, end) => {
  const [row] = await CommissionTransaction.aggregate([
    { $match: { ...real, ...LIVE_SALE, createdAt: { $gte: start, $lt: end } } },
    { $group: { _id: null, sales: { $sum: NET_BASE }, orders: { $sum: 1 }, partners: { $addToSet: '$partner' } } },
  ]);
  return { sales: roundMoney(row?.sales ?? 0), orders: row?.orders ?? 0, partners: (row?.partners ?? []).map(String) };
};

const pct = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 100) : null);

/** @route GET /api/v1/partners/overview?period=today|7d|month|90d */
export const getOverview = asyncHandler(async (req, res) => {
  const period = PERIODS.includes(req.query.period) ? req.query.period : 'month';
  const money = canSeePartnerMoney(req);
  const range = periodRange(period);
  const settings = await getPartnerSettings();
  const payoutDays = settings.partnerPayoutDays ?? 3;
  // Sample data of a partner being shown to someone is not a number of ours.
  const real = await realPartners();
  const realActive = { ...ACTIVE, _id: real.partner };
  const [current, previous, series, previousSeries, active, everSold, pendingApps, pendingCount, top, byTier] = await Promise.all([
    windowTotals(real, range.start, range.end),
    windowTotals(real, range.prevStart, range.prevEnd),
    salesSeries(real, range.start, range.end),
    salesSeries(real, range.prevStart, range.prevEnd, Math.max(1, Math.ceil((+range.end - +range.start) / DAY))),
    User.find(realActive).select('_id').lean(),
    CommissionTransaction.distinct('partner', { ...real, kind: 'order' }),
    PartnerApplication.find({ status: 'pending' }).sort({ createdAt: 1 }).limit(3).select('name createdAt instagram governorate').lean(),
    PartnerApplication.countDocuments({ status: 'pending' }),
    CommissionTransaction.aggregate([
      { $match: { ...real, ...LIVE_SALE, createdAt: { $gte: range.start, $lt: range.end } } },
      { $group: { _id: '$partner', sales: { $sum: NET_BASE }, orders: { $sum: 1 } } },
      { $sort: { sales: -1 } },
      { $limit: 5 },
    ]),
    User.aggregate([{ $match: realActive }, { $group: { _id: { $ifNull: ['$partner.tier', 'basic'] }, count: { $sum: 1 } } }]),
  ]);
  const activeIds = active.map((u) => String(u._id));
  const sold = new Set(everSold.map(String));
  const topUsers = await User.find({ _id: { $in: top.map((t) => t._id) } }).select('name referralCode partner.tier').lean();
  const tiers = sortedTiers(settings);

  const data = {
    period,
    range: { start: range.start, end: range.end, previousStart: range.prevStart, previousEnd: range.prevEnd },
    headline: {
      sales: { amount: current.sales, previous: previous.sales, changePercent: pct(current.sales, previous.sales) },
      orders: { count: current.orders, previous: previous.orders, changePercent: pct(current.orders, previous.orders) },
      sellers: { sold: current.partners.filter((id) => activeIds.includes(id)).length, total: activeIds.length, neverSold: activeIds.filter((id) => !sold.has(id)).length },
      /** Money the programme owes partners: only for admins who can read payouts. */
      owed: null,
    },
    series,
    previousSeries,
    waiting: {
      applications: { count: pendingCount, oldestAt: pendingApps[0]?.createdAt ?? null, items: pendingApps },
      withdrawals: null,
      risk: await countCases(),
    },
    topPartners: top.map((t) => {
      const user = topUsers.find((u) => String(u._id) === String(t._id));
      return { _id: t._id, name: user?.name ?? '—', code: user?.referralCode ?? '', tier: tierView(tiers.find((x) => x.key === (user?.partner?.tier || 'basic'))) ?? 'basic', sales: roundMoney(t.sales), orders: t.orders };
    }),
    levels: {
      enabled: Boolean(settings.partnersHub?.tiersEnabled),
      distribution: tiers.map((t) => ({ ...tierView(t), count: byTier.find((b) => b._id === t.key)?.count ?? 0 })),
    },
    money,
    content: await overviewContent().catch(() => null),
  };

  if (money) {
    const [ledger, withdrawals, openRows] = await Promise.all([
      CommissionTransaction.aggregate([{ $match: { ...real, status: { $in: ['available', 'holding'] } } }, { $group: { _id: null, amount: { $sum: '$amount' } } }]),
      WithdrawalRequest.aggregate([{ $match: real }, { $group: { _id: '$status', amount: { $sum: '$amount' }, count: { $sum: 1 } } }]),
      WithdrawalRequest.find({ ...real, status: { $in: OPEN_WITHDRAWAL } }).sort({ createdAt: 1 }).select('createdAt amount').lean(),
    ]);
    const sum = (list, keys) => list.filter((w) => keys.includes(w._id)).reduce((s, w) => s + w.amount, 0);
    const requested = sum(withdrawals, OPEN_WITHDRAWAL);
    data.headline.owed = { amount: roundMoney((ledger[0]?.amount ?? 0) - requested - sum(withdrawals, ['paid'])), requested: roundMoney(requested) };
    data.waiting.lowMargin = await CommissionTransaction.countDocuments(lowMarginFilter(real));
    data.waiting.withdrawals = {
      count: openRows.length,
      amount: roundMoney(requested),
      oldestAt: openRows[0]?.createdAt ?? null,
      lateCount: openRows.filter((w) => +new Date(w.createdAt) + payoutDays * DAY < Date.now()).length,
    };
  } else {
    delete data.waiting.withdrawals;
  }
  sendResponse(res, { message: 'Overview', data });
});

// ── Directory ──

const SORTS = ['sales', 'name', 'since', 'level', 'active'];

/** @route GET /api/v1/partners/directory?status=active|suspended|all&q&sort=sales|name|since|level&tier=<key>&page&limit */
export const listDirectory = asyncHandler(async (req, res) => {
  const requested = ['active', 'suspended', 'all'].includes(req.query.status) ? req.query.status : 'active';
  const sort = SORTS.includes(req.query.sort) ? req.query.sort : 'sales';
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.max(5, Math.min(100, Number.parseInt(req.query.limit, 10) || 25));
  const money = canSeePartnerMoney(req);
  const settings = await getPartnerSettings();
  const tiers = sortedTiers(settings);

  const segment = SEGMENTS.includes(req.query.segment) ? req.query.segment : 'all';
  // A group decides which partners are listed: "suspended" is the stopped ones, the others are active partners.
  const status = segment === 'all' ? requested : segment === 'suspended' ? 'suspended' : 'active';
  const filter = status === 'active' ? ACTIVE : status === 'suspended' ? { 'partner.status': 'suspended', 'partner.isPartner': false } : { $or: [ACTIVE, { 'partner.status': 'suspended' }] };
  const q = String(req.query.q || '').trim();
  const search = q ? { $or: ['name', 'email', 'phone', 'referralCode'].map((f) => ({ [f]: { $regex: escapeRegex(q), $options: 'i' } })) } : null;
  const samples = await demoPartnerIds();
  const isSample = (id) => samples.some((s) => String(s) === String(id));
  const [users, counts, everyone] = await Promise.all([
    User.find(search ? { $and: [filter, search] } : filter)
      .select('name email phone referralCode lastActiveAt partner.isPartner partner.status partner.since partner.tier partner.view partner.tabs partner.rateMode partner.rateBonus partner.commissionRate partner.discountValue partner.portalActivatedAt partner.suspendReason partner.suspendedAt partner.tierKeptUntil partner.instagram partner.facebook')
      .lean(),
    User.aggregate([{ $match: { _id: { $nin: samples }, $or: [ACTIVE, { 'partner.status': 'suspended' }] } }, { $group: { _id: '$partner.isPartner', count: { $sum: 1 } } }]),
    User.find({ $or: [ACTIVE, { 'partner.status': 'suspended' }] }).select('_id partner.isPartner partner.instagram partner.facebook').lean(),
  ]);
  // Groups for every partner (the counts above the list ignore the search), computed once.
  const now = new Date();
  const facts = await segmentFacts(everyone.filter(isPartner).map((u) => u._id), settings.partnerPayoutDays ?? 3, now);
  const groupsOf = (u) =>
    segmentsOf({ active: isPartner(u), lastSaleAt: facts.lastSale.get(String(u._id)), lateWithdrawal: facts.lateWithdrawal.has(String(u._id)), lateContent: facts.lateContent.has(String(u._id)), now });
  const segmentCounts = countSegments(everyone.filter((u) => !isSample(u._id)).map(groupsOf));
  const tierKey = String(req.query.tier || '').trim().toLowerCase();
  const bySegment = segment === 'all' ? users : users.filter((u) => inSegment(groupsOf(u), segment));
  const byTier = tierKey ? bySegment.filter((u) => (u.partner?.tier || 'basic') === tierKey) : bySegment;
  /** ?accounts=missing: active partners whose Instagram or Facebook is not saved yet. */
  const lacks = (u) => isPartner(u) && missingAccounts(u).length > 0;
  const listed = req.query.accounts === 'missing' ? byTier.filter(lacks) : byTier;
  const ids = listed.map((u) => u._id);
  const month = monthOf();
  const [placed, delivered, open, lastOrders, ownPosts] = await Promise.all([
    CommissionTransaction.aggregate([
      { $match: { ...LIVE_SALE, partner: { $in: ids }, createdAt: { $gte: month.start, $lt: month.end } } },
      { $group: { _id: '$partner', sales: { $sum: NET_BASE }, orders: { $sum: 1 } } },
    ]),
    deliveredSalesByPartner(month.start, month.end, ids),
    money ? WithdrawalRequest.aggregate([{ $match: { partner: { $in: ids }, status: { $in: OPEN_WITHDRAWAL } } }, { $group: { _id: '$partner', amount: { $sum: '$amount' } } }]) : [],
    CommissionTransaction.aggregate([{ $match: { partner: { $in: ids }, kind: 'order' } }, { $group: { _id: '$partner', at: { $max: '$createdAt' } } }]),
    ownPostsMany(ids),
  ]);
  const balances = money ? new Map(await Promise.all(ids.map(async (id) => [String(id), await partnerBalance(id)]))) : null;

  let rows = listed.map((u) => {
    const id = String(u._id);
    const p = placed.find((r) => String(r._id) === id);
    const tier = tiers.find((t) => t.key === (u.partner?.tier || 'basic'));
    return {
      _id: u._id,
      /** Shows sample data: listed, never counted. */
      demo: isSample(u._id),
      name: u.name,
      email: /@oauth\./i.test(u.email) ? '' : u.email,
      phone: u.phone || '',
      code: u.referralCode ?? '',
      status: isPartner(u) ? 'active' : 'suspended',
      suspendReason: isPartner(u) ? '' : u.partner?.suspendReason ?? '',
      since: u.partner?.since ?? null,
      tier: tierView(tier) ?? { key: u.partner?.tier || 'basic', nameAr: '', nameEn: '' },
      rate: baseRateFor(u, settings),
      customRate: u.partner?.commissionRate ?? null,
      /** Placed with the code this month, not cancelled. */
      monthSales: roundMoney(p?.sales ?? 0),
      monthOrders: p?.orders ?? 0,
      /** Delivered this month: what level progress counts. */
      monthDelivered: delivered.get(id) ?? 0,
      lastOrderAt: lastOrders.find((r) => String(r._id) === id)?.at ?? null,
      /** The last sale made with their code that was not cancelled. */
      lastSaleAt: facts.lastSale.get(id) ?? null,
      /** Why this partner needs a call: 'withdrawal' (waiting too long) and/or 'lateContent'. */
      followUp: groupsOf(u).reasons,
      /** Approved posts on their own in the last 90 days. */
      ownPosts: ownPosts.get(id) ?? 0,
      missingAccounts: isPartner(u) ? missingAccounts(u) : [],
      view: u.partner?.view || 'full',
      hasOwnTabs: Object.keys(ownTabChoices(u)).length > 0,
      opened: Boolean(u.partner?.portalActivatedAt),
      ...(money ? { available: balances.get(id).available, onTheWay: balances.get(id).pending, holding: balances.get(id).holding, openWithdrawal: roundMoney(open.find((r) => String(r._id) === id)?.amount ?? 0) } : {}),
    };
  });
  const order = (a, b) => {
    if (sort === 'name') return String(a.name).localeCompare(String(b.name), 'ar');
    if (sort === 'active') return b.ownPosts - a.ownPosts || b.monthSales - a.monthSales;
    if (sort === 'since') return +new Date(b.since ?? 0) - +new Date(a.since ?? 0);
    if (sort === 'level') return tierIndex(tiers, b.tier.key) - tierIndex(tiers, a.tier.key) || b.monthSales - a.monthSales;
    return b.monthSales - a.monthSales || String(a.name).localeCompare(String(b.name), 'ar');
  };
  rows = rows.sort(order);
  const total = rows.length;
  rows = rows.slice((page - 1) * limit, page * limit);
  const kept = await commitmentMany(rows.map((r) => r._id));
  rows = rows.map((r) => ({ ...r, commitment: kept.get(String(r._id)) ?? null }));
  sendResponse(res, {
    message: 'Partners',
    data: {
      rows,
      counts: { active: counts.find((c) => c._id === true)?.count ?? 0, suspended: counts.find((c) => c._id === false)?.count ?? 0, ...segmentCounts, noAccounts: everyone.filter((u) => !isSample(u._id) && lacks(u)).length },
      tier: tierKey ? tierView(tiers.find((x) => x.key === tierKey)) ?? { key: tierKey, nameAr: tierKey, nameEn: tierKey } : null,
      total,
      page,
      limit,
      pages: Math.max(1, Math.ceil(total / limit)),
      money,
    },
  });
});

// ── One partner ──

const findPartnerOrFail = async (id, select = '') => {
  const user = await User.findById(id).select(`name email phone role referralCode referralCoupon lastActiveAt partner ${select}`);
  if (!user || (!isPartner(user) && user.partner?.status !== 'suspended')) throw new ApiError('Partner not found', 404);
  return user;
};

/** @route GET /api/v1/partners/users/:id/tracking?days=30 — visits, visitors and orders of their link and code. */
export const getPartnerTracking = asyncHandler(async (req, res) => {
  const user = await findPartnerOrFail(req.params.id);
  const data = await trackingOf(user._id, Number(req.query.days) || 30);
  const others = await User.find({ _id: { $in: data.list.map((row) => row.other).filter(Boolean) } }).select('name').lean();
  const names = new Map(others.map((u) => [String(u._id), { _id: u._id, name: u.name }]));
  sendResponse(res, { message: 'Partner tracking', data: { ...data, list: data.list.map((row) => ({ ...row, other: names.get(row.other) ?? null })) } });
});

/** @route GET /api/v1/partners/users/:id/hub — everything on the partner's page in the dashboard. */
export const getPartnerPage = asyncHandler(async (req, res) => {
  const user = await findPartnerOrFail(req.params.id);
  const money = canSeePartnerMoney(req);
  const settings = await getPartnerSettings();
  const month = monthOf();
  const id = oid(user._id);
  const [level, placed, lifetime, orders, series, application, withdrawals, challengeWins] = await Promise.all([
    levelStatus(user, settings),
    CommissionTransaction.aggregate([
      { $match: { ...LIVE_SALE, partner: id, createdAt: { $gte: month.start, $lt: month.end } } },
      { $group: { _id: null, sales: { $sum: NET_BASE }, orders: { $sum: 1 } } },
    ]),
    CommissionTransaction.aggregate([
      { $match: { ...LIVE_SALE, partner: id } },
      ...WITH_CUSTOMER,
      { $group: { _id: null, sales: { $sum: NET_BASE }, orders: { $sum: 1 }, customers: { $addToSet: '$customer' } } },
    ]),
    CommissionTransaction.find({ partner: id, kind: 'order' }).sort({ createdAt: -1 }).limit(30).populate('buyer', 'name phone').populate('order', 'orderStatus deliveredAt customerName').lean(),
    monthlyDelivered(user._id),
    PartnerApplication.findOne({ user: user._id, status: 'approved' }).sort({ createdAt: -1 }).select('instagram facebook whatsapp bestContent governorate reviewedAt interests area tiktok followers contentType ideas terms').populate('reviewedBy', 'name').lean(),
    money ? WithdrawalRequest.find({ partner: id }).sort({ createdAt: -1 }).limit(20).select('amount status reference adminNote createdAt paidAt').lean() : [],
    ChallengeAward.countDocuments({ partner: id, status: { $in: ['pending', 'confirmed'] } }),
  ]);
  const data = {
    demo: await isDemoPartner(user._id),
    /** Cases waiting for the team about this partner or their orders. */
    risk: await countCases(casesOf(user._id)),
    profile: {
      _id: user._id,
      name: user.name,
      email: /@oauth\./i.test(user.email) ? '' : user.email,
      phone: user.phone || '',
      code: user.referralCode ?? '',
      status: isPartner(user) ? 'active' : 'suspended',
      since: user.partner.since,
      source: user.partner.source,
      lastActiveAt: user.lastActiveAt,
      opened: Boolean(user.partner.portalActivatedAt),
      invitedAt: user.partner.portalInvitedAt,
      instagram: user.partner.instagram || application?.instagram || '',
      facebook: user.partner.facebook || application?.facebook || '',
      governorate: application?.governorate ?? '',
      area: application?.area ?? '',
      tiktok: user.partner.tiktok || application?.tiktok || '',
      missingAccounts: missingAccounts(user),
      followers: application?.followers ?? '',
      interests: application?.interests ?? [],
      contentType: application?.contentType ?? '',
      ideas: application?.ideas ?? '',
      bestContent: application?.bestContent ?? '',
      approvedBy: application?.reviewedBy?.name ?? null,
      approvedAt: application?.reviewedAt ?? null,
      /** Accepted when they applied, or told about later. Both null = from before the terms were kept. */
      agreed: { version: application?.terms?.version ?? null, at: application?.terms?.acceptedAt ?? null, toldVersion: user.partner.termsNotice?.version ?? null, toldAt: user.partner.termsNotice?.sentAt ?? null },
      notes: user.partner.notes || '',
      locale: user.partner.locale || 'ar',
    },
    suspension: isPartner(user) ? null : { reason: user.partner.suspendReason || '', at: user.partner.suspendedAt ?? null },
    commitment: await commitment(user._id),
    ownPosts: (await ownPostsMany([user._id])).get(String(user._id)) ?? 0,
    tasks: canSeePartnerContent(req) ? await recentTasks(user._id) : null,
    terms: {
      tier: user.partner.tier || 'basic',
      rateMode: user.partner.rateMode ?? null,
      rateBonus: user.partner.rateBonus ?? null,
      commissionRate: user.partner.commissionRate ?? null,
      discountValue: user.partner.discountValue ?? null,
      rate: baseRateFor(user, settings),
      normalRate: baseRateFor({ partner: { tier: user.partner.tier, rateMode: 'level' } }, settings),
    },
    level,
    sales: {
      month: { key: month.key, placed: roundMoney(placed[0]?.sales ?? 0), orders: placed[0]?.orders ?? 0, delivered: level.monthSales },
      lifetime: { sales: roundMoney(lifetime[0]?.sales ?? 0), orders: lifetime[0]?.orders ?? 0, customers: (lifetime[0]?.customers ?? []).filter(Boolean).length },
      months: series,
      challengeWins,
    },
    orders: orders.map((row) => ({
      _id: row._id,
      orderId: row.order?._id ?? null,
      orderRef: orderRef(row.order?._id ?? row.demo?.order),
      createdAt: row.createdAt,
      deliveredAt: row.order?.deliveredAt ?? row.demo?.deliveredAt ?? null,
      customer: row.buyer?.name ?? row.order?.customerName ?? row.demo?.customer ?? '—',
      base: row.base,
      state: rowState(row),
      review: reviewOf(row),
      releaseAt: row.releaseAt ?? null,
      ...(money ? { rate: row.rate, boost: row.boost, commission: row.amount } : {}),
    })),
    view: {
      template: user.partner.view || 'full',
      own: ownTabChoices(user),
      tabs: effectiveTabs(user, settings),
      hiddenChallenges: user.partner.hiddenChallenges ?? [],
    },
    money: null,
  };
  if (money) {
    const [balance, ledger] = await Promise.all([partnerBalance(user._id), buildMoney(user, { filter: 'all', page: 1, limit: 30 })]);
    data.money = {
      balance: { available: balance.available, onTheWay: balance.pending, holding: balance.holding, withdrawn: balance.withdrawn, inWithdrawal: balance.inWithdrawal, earned: balance.earned },
      minWithdrawal: settings.partnerMinWithdrawal,
      ledger: ledger.rows,
      withdrawals: withdrawals.map((w) => ({
        _id: w._id,
        amount: w.amount,
        status: w.status,
        method: w.method,
        reference: w.reference,
        adminNote: w.adminNote,
        createdAt: w.createdAt,
        paidAt: w.paidAt,
      })),
      payoutMethods: (user.partner.payoutMethods ?? []).map(methodView),
    };
  }
  sendResponse(res, { message: 'Partner', data });
});

/** @route GET /api/v1/partners/users/:id/preview/:page (home|money|levels|account) — what the partner sees. */
export const previewAsPartner = asyncHandler(async (req, res) => {
  const user = await findPartnerOrFail(req.params.id, 'name');
  const page = { home: buildHome, money: (u) => buildMoney(u, { filter: 'all', page: 1, limit: 20 }), levels: buildLevels, account: buildAccount }[req.params.page];
  if (!page) throw new ApiError('Unknown page', 404);
  const settings = await getPartnerSettings();
  sendResponse(res, {
    message: 'Preview',
    data: { readOnly: true, page: req.params.page, partner: { _id: user._id, name: user.name }, tabs: effectiveTabs(user, settings), data: await page(user) },
  });
});

const statusView = (user) => ({ status: user.partner?.status ?? null, reason: user.partner?.suspendReason ?? '' });

/** @route POST /api/v1/partners/users/:id/suspend { reason } */
export const suspendPartner = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select('name email role partner referralCode referralCoupon');
  if (!user || !isPartner(user)) throw new ApiError('This account is not an active partner', 404, { code: 'NOT_ACTIVE' });
  const reason = String(req.body.reason).trim();
  const before = statusView(user);
  user.partner.isPartner = false;
  user.partner.status = 'suspended';
  user.partner.suspendedAt = new Date();
  user.partner.suspendReason = reason;
  await user.save();
  // The code stops working at checkout; orders already placed keep their commission.
  if (user.referralCoupon) await Coupon.updateOne({ _id: user.referralCoupon }, { $set: { isActive: false } });
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: `Stopped a partner (${reason})`,
    changes: diffFields(before, statusView(user)),
  });
  await notifyPartner('suspended', {
    userId: user._id,
    to: await contactEmail(user),
    params: { reason },
    mail: { locale: user.partner.locale || 'ar', name: user.name, code: user.referralCode, reason },
  });
  sendResponse(res, { message: 'Partner stopped', data: { status: 'suspended', reason } });
});

/** @route POST /api/v1/partners/users/:id/reactivate */
export const reactivatePartner = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select('name email role partner referralCode referralCoupon');
  if (!user || isPartner(user) || user.partner?.status !== 'suspended') throw new ApiError('This partner is not stopped', 404, { code: 'NOT_SUSPENDED' });
  const before = statusView(user);
  user.partner.isPartner = true;
  user.partner.status = 'active';
  user.partner.suspendedAt = null;
  user.partner.suspendReason = '';
  await user.save();
  if (user.referralCoupon) await Coupon.updateOne({ _id: user.referralCoupon }, { $set: { isActive: true } });
  await applyPartnerDiscount(user.toObject(), await getPartnerSettings());
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: 'Reactivated a partner',
    changes: diffFields(before, statusView(user)),
  });
  await notifyPartner('reactivated', {
    userId: user._id,
    to: await contactEmail(user),
    mail: { locale: user.partner.locale || 'ar', name: user.name, code: user.referralCode },
  });
  sendResponse(res, { message: 'Partner reactivated', data: { status: 'active' } });
});

/** @route PUT /api/v1/partners/users/:id/view { view?, tabs? } — template and per-tab choices for one partner. */
export const setPartnerView = asyncHandler(async (req, res) => {
  const user = await findPartnerOrFail(req.params.id);
  const set = {};
  const unset = {};
  if (req.body.view !== undefined) set['partner.view'] = req.body.view;
  for (const [tab, value] of Object.entries(req.body.tabs ?? {})) {
    if (!HUB_FEATURES.includes(tab)) throw new ApiError(`Unknown tab: ${tab}`, 400);
    if (value === null) unset[`partner.tabs.${tab}`] = '';
    else set[`partner.tabs.${tab}`] = Boolean(value);
  }
  if (req.body.resetTabs === true) {
    unset['partner.tabs'] = '';
    for (const key of Object.keys(set)) if (key.startsWith('partner.tabs.')) delete set[key];
  }
  const update = { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) };
  if (!Object.keys(update).length) throw new ApiError('Nothing to save', 400);
  await User.updateOne({ _id: user._id }, update, { timestamps: false });
  const fresh = await User.findById(user._id).select('partner');
  const viewOf = (u) => ({ template: u.partner.view || 'full', ...Object.fromEntries(Object.entries(ownTabChoices(u)).map(([tab, on]) => [`tab: ${tab}`, on])) });
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: 'Changed what a partner sees',
    changes: diffFields(viewOf(user), viewOf(fresh)),
  });
  const settings = await getPartnerSettings();
  sendResponse(res, { message: 'Saved', data: { template: fresh.partner.view || 'full', own: ownTabChoices(fresh), tabs: effectiveTabs({ _id: user._id, partner: fresh.partner }, settings) } });
});

// ── Levels settings ──

const KEY = /^[a-z0-9_-]{2,30}$/;

/** Refuse a tier list the system cannot work with. Returns the list sorted by number. */
const checkTiers = (list) => {
  if (!Array.isArray(list) || !list.length || list.length > 8) throw new ApiError('Add between 1 and 8 levels', 400, { code: 'TIERS_COUNT' });
  const tiers = list.map((t) => ({
    key: String(t.key ?? '').trim().toLowerCase(),
    nameAr: String(t.nameAr ?? '').trim(),
    nameEn: String(t.nameEn ?? '').trim(),
    minMonthlySales: Number(t.minMonthlySales),
    commissionRate: Number(t.commissionRate),
    customerDiscount: Number(t.customerDiscount),
  }));
  for (const t of tiers) {
    if (!KEY.test(t.key)) throw new ApiError(`Level key "${t.key}" must be 2-30 lowercase letters, numbers, - or _`, 400, { code: 'TIER_KEY' });
    if (!t.nameAr || !t.nameEn || t.nameAr.length > 40 || t.nameEn.length > 40) throw new ApiError('Every level needs an Arabic and an English name (up to 40 characters)', 400, { code: 'TIER_NAME' });
    if (!(t.minMonthlySales >= 0) || !(t.commissionRate >= 0 && t.commissionRate <= 100) || !(t.customerDiscount >= 0 && t.customerDiscount <= 100)) {
      throw new ApiError('Check the numbers of the levels', 400, { code: 'TIER_NUMBERS' });
    }
  }
  if (new Set(tiers.map((t) => t.key)).size !== tiers.length) throw new ApiError('Two levels have the same key', 400, { code: 'TIER_DUPLICATE' });
  const sorted = [...tiers].sort((a, b) => a.minMonthlySales - b.minMonthlySales);
  if (new Set(sorted.map((t) => t.minMonthlySales)).size !== sorted.length) throw new ApiError('Two levels start at the same sales number', 400, { code: 'TIER_SAME_MIN' });
  if (sorted[0].key !== 'basic' || sorted[0].minMonthlySales !== 0) {
    throw new ApiError('The first level must be "basic" and start from 0', 400, { code: 'TIER_BASIC' });
  }
  return sorted;
};

/** @route GET /api/v1/partners/levels — the levels, the switch and how many partners are on each. */
export const getLevelsSettings = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const month = monthOf();
  const realActive = { ...ACTIVE, _id: { $nin: await demoPartnerIds() } };
  const [byTier, partners] = await Promise.all([
    User.aggregate([{ $match: realActive }, { $group: { _id: { $ifNull: ['$partner.tier', 'basic'] }, count: { $sum: 1 } } }]),
    User.find(realActive).select('partner.tier').lean(),
  ]);
  const sales = await deliveredSalesByPartner(month.start, month.end, partners.map((p) => p._id));
  const sorted = sortedTiers(settings);
  const near = nearCounts(sorted, partners, sales);
  sendResponse(res, {
    message: 'Levels',
    data: {
      enabled: Boolean(settings.partnersHub?.tiersEnabled),
      defaultRate: settings.partnerCommissionRate,
      referralDiscount: { type: settings.referralDiscountType, value: settings.referralDiscountValue },
      tiers: sorted.map((t, i) => ({ ...t.toObject(), partners: byTier.find((b) => b._id === t.key)?.count ?? 0, near: near[i] })),
      /** Partners on a level key that is not in the list (should be 0). */
      orphans: byTier.filter((b) => !settings.partnerTiers.some((t) => t.key === b._id)).reduce((s, b) => s + b.count, 0),
    },
  });
});

const rateWith = (enabled, tiers, key, partner, fallback) => planRate(partner, (enabled ? tiers.find((t) => t.key === key) : null)?.commissionRate ?? null, fallback);
const discountWith = (enabled, tiers, key, own, settings) => {
  if (own != null) return own;
  const tier = enabled ? tiers.find((t) => t.key === key) : null;
  return tier ? tier.customerDiscount : settings.referralDiscountValue;
};

/** Where a partner ends up if the list becomes `newTiers`. */
const simulate = ({ partner, sales, oldTiers, newTiers, oldEnabled, newEnabled, settings }) => {
  const key = partner.partner?.tier || 'basic';
  const ownDiscount = partner.partner?.discountValue ?? null;
  let nextKey = key;
  let forcedDown = false;
  if (!newTiers.some((t) => t.key === key)) {
    const oldMin = oldTiers.find((t) => t.key === key)?.minMonthlySales ?? 0;
    const below = newTiers.filter((t) => t.minMonthlySales <= oldMin);
    nextKey = (below.at(-1) ?? newTiers[0]).key;
    forcedDown = true;
  }
  let up = false;
  if (newEnabled) {
    const reached = tierForSales(newTiers, sales);
    if (reached > tierIndex(newTiers, nextKey)) {
      nextKey = newTiers[reached].key;
      up = true;
    }
  }
  const before = rateWith(oldEnabled, oldTiers, key, partner.partner, settings.partnerCommissionRate);
  const after = rateWith(newEnabled, newTiers, nextKey, partner.partner, settings.partnerCommissionRate);
  return {
    key,
    nextKey,
    up,
    down: forcedDown,
    before,
    after,
    discountBefore: discountWith(oldEnabled, oldTiers, key, ownDiscount, settings),
    discountAfter: discountWith(newEnabled, newTiers, nextKey, ownDiscount, settings),
  };
};

/** What saving `{ tiers, enabled }` would do to each partner: nothing is written. */
const levelImpact = async (settings, { tiers, enabled }) => {
  const oldTiers = sortedTiers(settings);
  const oldEnabled = Boolean(settings.partnersHub?.tiersEnabled);
  const newTiers = tiers ? checkTiers(tiers) : oldTiers.map((t) => t.toObject());
  const newEnabled = enabled ?? oldEnabled;
  const month = monthOf();
  const partners = await User.find({ ...ACTIVE, _id: { $nin: await demoPartnerIds() } }).select('name referralCode partner.tier partner.rateMode partner.rateBonus partner.commissionRate partner.discountValue').lean();
  const sales = await deliveredSalesByPartner(month.start, month.end, partners.map((p) => p._id));
  const cap = (list) => list.slice(0, 100);
  const buckets = { up: [], down: [], rateRises: [], rateDrops: [], discountChanges: [] };
  const perTier = new Map(newTiers.map((t) => [t.key, { ...t, partners: 0, rateRises: 0, rateDrops: 0 }]));
  let unchanged = 0;
  for (const p of partners) {
    const r = simulate({ partner: p, sales: sales.get(String(p._id)) ?? 0, oldTiers, newTiers, oldEnabled, newEnabled, settings });
    const item = { _id: p._id, name: p.name, code: p.referralCode ?? '', from: { tier: r.key, rate: r.before }, to: { tier: r.nextKey, rate: r.after } };
    if (r.up) buckets.up.push(item);
    if (r.down) buckets.down.push(item);
    if (r.after > r.before) buckets.rateRises.push(item);
    if (r.after < r.before) buckets.rateDrops.push(item);
    if (r.discountAfter !== r.discountBefore) buckets.discountChanges.push(item);
    if (!r.up && !r.down && r.after === r.before && r.discountAfter === r.discountBefore) unchanged += 1;
    const row = perTier.get(r.key) ?? perTier.get(r.nextKey);
    if (row) {
      row.partners += 1;
      if (r.after > r.before) row.rateRises += 1;
      if (r.after < r.before) row.rateDrops += 1;
    }
  }
  return {
    enabled: newEnabled,
    wasEnabled: oldEnabled,
    partners: partners.length,
    unchanged,
    ...Object.fromEntries(Object.entries(buckets).map(([k, list]) => [k, { count: list.length, list: cap(list) }])),
    tiers: newTiers.map((t) => {
      const old = oldTiers.find((o) => o.key === t.key);
      const row = perTier.get(t.key);
      return {
        key: t.key,
        nameAr: t.nameAr,
        nameEn: t.nameEn,
        before: old ? { minMonthlySales: old.minMonthlySales, commissionRate: old.commissionRate, customerDiscount: old.customerDiscount } : null,
        after: { minMonthlySales: t.minMonthlySales, commissionRate: t.commissionRate, customerDiscount: t.customerDiscount },
        partners: row.partners,
        rateRises: row.rateRises,
        rateDrops: row.rateDrops,
      };
    }),
    removed: oldTiers.filter((o) => !newTiers.some((t) => t.key === o.key)).map((o) => tierView(o)),
  };
};

/** @route POST /api/v1/partners/levels/preview { tiers?, enabled? } — how many move and whose rate changes. */
export const previewLevels = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Impact', data: await levelImpact(await getPartnerSettings(), { tiers: req.body.tiers, enabled: req.body.enabled }) });
});

/** Every level's numbers by name, for the activity log. */
const levelsView = (settings) => ({
  levelsOn: Boolean(settings.partnersHub?.tiersEnabled),
  ...Object.fromEntries(sortedTiers(settings).flatMap((t) => [[`${t.key}: sales`, t.minMonthlySales], [`${t.key}: commission %`, t.commissionRate], [`${t.key}: discount %`, t.customerDiscount]])),
});

/** @route PUT /api/v1/partners/levels { tiers?, enabled? } — save, then move people and fix their code discount. */
export const saveLevels = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const impact = await levelImpact(settings, { tiers: req.body.tiers, enabled: req.body.enabled });
  const oldTiers = sortedTiers(settings).map((t) => t.toObject());
  const before = levelsView(settings);
  if (req.body.tiers) settings.partnerTiers = checkTiers(req.body.tiers);
  if (req.body.enabled !== undefined) settings.set('partnersHub.tiersEnabled', Boolean(req.body.enabled));
  settings.updatedBy = req.user._id;
  await settings.save();

  const fresh = await getPartnerSettings();
  const tiers = sortedTiers(fresh);
  const keys = new Set(tiers.map((t) => t.key));
  const partners = await User.find({ $or: [ACTIVE, { 'partner.status': 'suspended' }] }).select('partner referralCoupon').lean();
  const now = new Date();
  for (const p of partners) {
    const key = p.partner?.tier || 'basic';
    if (!keys.has(key)) {
      // Their level was removed: the highest level at or below it takes them in.
      const oldMin = oldTiers.find((t) => t.key === key)?.minMonthlySales ?? 0;
      const target = tiers.filter((t) => t.minMonthlySales <= oldMin).at(-1) ?? tiers[0];
      await User.updateOne(
        { _id: p._id },
        { $set: { 'partner.tier': target.key, 'partner.tierFrom': key, 'partner.tierSince': now, 'partner.tierKeptUntil': endOfNextMonth(now), 'partner.tierSeenAt': now } },
        { timestamps: false }
      );
    }
  }
  const after = await User.find({ $or: [ACTIVE, { 'partner.status': 'suspended' }] }).select('partner referralCoupon').lean();
  for (const p of after) {
    if (isPartner(p)) await applyPartnerDiscount(p, fresh);
    if (isPartner(p)) await evaluateTier(p._id);
  }
  await saveAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'settings',
    resourceId: fresh._id,
    resourceLabel: 'Partner levels',
    changes: diffFields(before, levelsView(fresh)),
    summary: `Saved partner levels (${impact.up.count} up, ${impact.down.count} down, ${impact.rateRises.count} rates rise)`,
  });
  sendResponse(res, { message: 'Levels saved', data: { impact: { up: impact.up.count, down: impact.down.count, rateRises: impact.rateRises.count, rateDrops: impact.rateDrops.count } } });
});

// ── What they see ──

const viewSnapshot = async (settings) => {
  const hub = settings.partnersHub;
  const customFilter = { ...ACTIVE, 'partner.tabs': { $exists: true, $ne: {} } };
  const [counts, customs, pilot, customList] = await Promise.all([
    User.aggregate([{ $match: ACTIVE }, { $group: { _id: { $ifNull: ['$partner.view', 'full'] }, count: { $sum: 1 } } }]),
    User.countDocuments(customFilter),
    User.find({ _id: { $in: hub.pilotPartners ?? [] } }).select('name referralCode').lean(),
    User.find(customFilter).select('name referralCode').sort({ name: 1 }).limit(50).lean(),
  ]);
  const features = Object.fromEntries(HUB_FEATURES.map((f) => [f, hub.features?.[f]]));
  const templates = Object.fromEntries(['full', 'sales'].map((v) => [v, Object.fromEntries(HUB_FEATURES.map((f) => [f, Boolean(hub.templates?.[v]?.[f])]))]));
  return {
    tabs: HUB_FEATURES,
    features,
    templates,
    defaultView: hub.defaultView || 'full',
    counts: { full: counts.find((c) => c._id === 'full')?.count ?? 0, sales: counts.find((c) => c._id === 'sales')?.count ?? 0, custom: customs },
    pilot: pilot.map((u) => ({ _id: u._id, name: u.name, code: u.referralCode ?? '' })),
    customList: customList.map((u) => ({ _id: u._id, name: u.name, code: u.referralCode ?? '' })),
  };
};

/** @route GET /api/v1/partners/view-settings */
export const getViewSettings = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'View settings', data: await viewSnapshot(await getPartnerSettings()) });
});

/** @route PUT /api/v1/partners/view-settings { features?, templates?, defaultView?, pilotPartners? } */
export const saveViewSettings = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const { features, templates, defaultView, pilotPartners } = req.body;
  for (const [tab, state] of Object.entries(features ?? {})) {
    if (!HUB_FEATURES.includes(tab) || !HUB_FEATURE_STATES.includes(state)) throw new ApiError(`Bad value for ${tab}`, 400);
    settings.set(`partnersHub.features.${tab}`, state);
  }
  for (const [view, tabs] of Object.entries(templates ?? {})) {
    if (!['full', 'sales'].includes(view)) throw new ApiError(`Unknown template: ${view}`, 400);
    for (const [tab, on] of Object.entries(tabs ?? {})) {
      if (!HUB_FEATURES.includes(tab)) throw new ApiError(`Unknown tab: ${tab}`, 400);
      settings.set(`partnersHub.templates.${view}.${tab}`, Boolean(on));
    }
  }
  if (defaultView !== undefined) settings.set('partnersHub.defaultView', defaultView);
  if (pilotPartners !== undefined) settings.set('partnersHub.pilotPartners', pilotPartners.map(oid));
  settings.updatedBy = req.user._id;
  await settings.save();
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'settings',
    resourceId: settings._id,
    resourceLabel: 'What partners see',
    summary: 'Changed what partners see',
  });
  sendResponse(res, { message: 'Saved', data: await viewSnapshot(settings) });
});

/** Partners on a template. Partners saved before the field existed count as `full`. */
const viewIs = (view) => (view === 'full' ? { $or: [{ 'partner.view': 'full' }, { 'partner.view': null }, { 'partner.view': { $exists: false } }] } : { 'partner.view': view });

const bulkFilter = (body) => {
  const and = [ACTIVE, { $nor: [viewIs(body.view)] }];
  if (body.scope === 'ids') and.push({ _id: { $in: (body.ids ?? []).map(oid) } });
  if (body.scope === 'view') and.push(viewIs(body.from));
  return { $and: and };
};

/**
 * @route POST /api/v1/partners/view-settings/bulk { scope: 'all'|'view'|'ids', from?, ids?, view, resetTabs?, dryRun? }
 * Moves a group to a template in one go. `dryRun` only says who would change.
 */
export const bulkSetView = asyncHandler(async (req, res) => {
  const filter = bulkFilter(req.body);
  const who = await User.find(filter).select('name referralCode').limit(200).lean();
  const count = await User.countDocuments(filter);
  if (req.body.dryRun) {
    return sendResponse(res, { message: 'Preview', data: { count, list: who.map((u) => ({ _id: u._id, name: u.name, code: u.referralCode ?? '' })) } });
  }
  const update = { $set: { 'partner.view': req.body.view }, ...(req.body.resetTabs ? { $unset: { 'partner.tabs': '' } } : {}) };
  const done = await User.updateMany(filter, update, { timestamps: false });
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'settings',
    resourceId: req.user._id,
    resourceLabel: 'What partners see',
    summary: `Moved ${done.modifiedCount} partners to the "${req.body.view}" template`,
  });
  sendResponse(res, { message: 'Saved', data: { changed: done.modifiedCount } });
});

// ── Messages ──

/** The partners an audience means. Everyone, level groups and selling/sleeping: active partners. A hand-picked list may include stopped ones. */
const PICK = 'name email partner referralCode avatar';
const audienceUsers = async (audience) => {
  if (audience.type === 'ids') {
    return User.find({ _id: { $in: (audience.ids ?? []).map(oid) }, $or: [ACTIVE, { 'partner.status': 'suspended' }] }).select(PICK);
  }
  if (audience.type === 'tiers') return User.find({ ...ACTIVE, 'partner.tier': { $in: audience.tiers ?? [] } }).select(PICK);
  if (audience.type === 'group') {
    const group = await PartnerGroup.findById(audience.group).lean();
    if (!group) throw new ApiError('This group was deleted', 404, { code: 'NO_GROUP' });
    return (await membersOf([group]))[0];
  }
  const active = await User.find(ACTIVE).select(PICK);
  if (audience.type === 'segment') {
    const settings = await getPartnerSettings();
    const now = new Date();
    const facts = await segmentFacts(active.map((u) => u._id), settings.partnerPayoutDays ?? 3, now);
    return active.filter((u) =>
      inSegment(segmentsOf({ active: true, lastSaleAt: facts.lastSale.get(String(u._id)), lateWithdrawal: facts.lateWithdrawal.has(String(u._id)), lateContent: facts.lateContent.has(String(u._id)), now }), audience.segment)
    );
  }
  return active;
};

/** @route POST /api/v1/partners/messages/preview { audience } */
export const previewMessage = asyncHandler(async (req, res) => {
  const users = await audienceUsers(req.body.audience);
  const card = (u) => ({ _id: u._id, name: u.name, avatar: u.avatar || '' });
  sendResponse(res, {
    message: 'Audience',
    data: {
      count: users.length,
      names: users.slice(0, 8).map((u) => u.name),
      sample: users.slice(0, 5).map(card),
      recipients: users.slice(0, 500).map((u) => ({ _id: u._id, name: u.name, code: u.referralCode ?? '' })),
    },
  });
});

/** Writes one message to each of these partners (bell, and email when asked). Returns how many emails are on their way and how many have no usable address. */
const deliver = async ({ users, title, body, button, important, email, sentBy, batch }) => {
  const hasMarks = /\{\s*(?:الاسم|name|الكود|code)\s*\}/i.test(`${title} ${body}`);
  let emailed = 0;
  let noAddress = 0;
  for (const user of users) {
    const text = personalize({ title, body }, user);
    const to = email ? await contactEmail(user) : '';
    const ok = await notifyPartner('message', {
      userId: user._id,
      to,
      params: { ...text, ...(button ? { button } : {}), ...(important ? { important: true } : {}), ...(hasMarks ? { template: { title, body } } : {}) },
      extra: { sentBy, batch },
      mail: email ? { locale: user.partner?.locale || 'ar', name: user.name, ...text, button } : {},
    });
    if (email && ok) emailed += 1;
    else if (email) noAddress += 1;
  }
  return { emailed, noAddress };
};

const buttonOf = (body) => {
  try {
    return normalizeButton({ button: body.button, link: body.link });
  } catch (error) {
    throw new ApiError(error.message, 400);
  }
};

/** @route POST /api/v1/partners/messages { audience, title, body, button?: {label,to}, link?, important?, email? } */
export const sendMessage = asyncHandler(async (req, res) => {
  const users = await audienceUsers(req.body.audience);
  if (!users.length) throw new ApiError('No partners match this audience', 400, { code: 'NO_AUDIENCE' });
  const batch = crypto.randomUUID();
  const { title, body } = req.body;
  const { emailed, noAddress } = await deliver({ users, title, body, button: buttonOf(req.body), important: req.body.important === true, email: req.body.email === true, sentBy: req.user._id, batch });
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'create',
    resourceType: 'partnerMessage',
    resourceId: req.user._id,
    resourceLabel: title,
    summary: `Sent a message to ${users.length} partners${emailed ? ` (${emailed} by email too)` : ''}`,
  });
  sendResponse(res, { statusCode: 201, message: 'Message sent', data: { batch, recipients: users.length, emailed, noAddress, minutes: emailed ? await minutesLeft() : 0 } });
});

/** @route GET /api/v1/partners/messages — what the team sent lately. */
export const listMessages = asyncHandler(async (req, res) => {
  const rows = await PartnerNotification.aggregate([
    { $match: { type: 'message', batch: { $ne: null } } },
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: '$batch',
        title: { $first: { $ifNull: ['$params.template.title', '$params.title'] } },
        body: { $first: { $ifNull: ['$params.template.body', '$params.body'] } },
        button: { $first: '$params.button' },
        link: { $first: '$params.link' },
        important: { $first: '$params.important' },
        sentAt: { $first: '$createdAt' },
        sentBy: { $first: '$sentBy' },
        recipients: { $sum: 1 },
        read: { $sum: { $cond: [{ $ne: ['$readAt', null] }, 1, 0] } },
      },
    },
    { $sort: { sentAt: -1 } },
    { $limit: 30 },
  ]);
  const emails = await batchCounts(rows.map((r) => r._id));
  const senders = await User.find({ _id: { $in: rows.map((r) => r.sentBy).filter(Boolean) } }).select('name').lean();
  sendResponse(res, {
    message: 'Messages',
    data: rows.map((r) => ({
      batch: r._id,
      title: r.title,
      body: r.body,
      button: r.button ?? (r.link ? { label: DEFAULT_BUTTON_LABEL, to: r.link } : null),
      important: Boolean(r.important),
      sentAt: r.sentAt,
      sentBy: senders.find((s) => String(s._id) === String(r.sentBy))?.name ?? null,
      recipients: r.recipients,
      read: r.read,
      /** null = it was not sent by email (or before emails were tracked). */
      emails: emails.get(r._id) ?? null,
    })),
  });
});

/** @route GET /api/v1/partners/messages/:batch — one send with who read it. */
export const getMessage = asyncHandler(async (req, res) => {
  const rows = await PartnerNotification.find({ type: 'message', batch: req.params.batch }).sort({ createdAt: 1 }).lean();
  if (!rows.length) throw new ApiError('Not found', 404);
  const first = rows[0];
  const [users, sender, emails] = await Promise.all([
    User.find({ _id: { $in: rows.map((r) => r.partner) } }).select('name referralCode').lean(),
    first.sentBy ? User.findById(first.sentBy).select('name').lean() : null,
    PartnerEmail.find({ batch: req.params.batch }).select('partner to status code detail sentAt doneAt').lean(),
  ]);
  const emailOf = new Map(emails.map(({ partner, status, ...e }) => [String(partner), { ...e, status: shownStatus(status) }]));
  const byId = new Map(users.map((u) => [String(u._id), u]));
  sendResponse(res, {
    message: 'Message',
    data: {
      batch: req.params.batch,
      title: first.params?.template?.title ?? first.params?.title ?? '',
      body: first.params?.template?.body ?? first.params?.body ?? '',
      button: messageRow(first).button,
      important: Boolean(first.params?.important),
      sentAt: first.createdAt,
      sentBy: sender?.name ?? null,
      recipients: rows.map((r) => ({ _id: r.partner, name: byId.get(String(r.partner))?.name ?? '', code: byId.get(String(r.partner))?.referralCode ?? '', readAt: r.readAt ?? null, email: emailOf.get(String(r.partner)) ?? null })),
    },
  });
});

/** @route POST /api/v1/partners/messages/:batch/resend-unread { email? } — a fresh copy for those who have not read it. */
export const resendUnread = asyncHandler(async (req, res) => {
  const rows = await PartnerNotification.find({ type: 'message', batch: req.params.batch, readAt: null }).lean();
  if (!rows.length) throw new ApiError('Everyone has read this message', 400, { code: 'NO_UNREAD' });
  const users = await User.find({ _id: { $in: rows.map((r) => r.partner) } }).select(PICK);
  const params = rows[0].params ?? {};
  const template = params.template ?? { title: params.title, body: params.body };
  const batch = crypto.randomUUID();
  const { emailed, noAddress } = await deliver({
    users,
    title: template.title,
    body: template.body,
    button: messageRow(rows[0]).button,
    important: Boolean(params.important),
    email: req.body?.email === true,
    sentBy: req.user._id,
    batch,
  });
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'create',
    resourceType: 'partnerMessage',
    resourceId: req.user._id,
    resourceLabel: template.title,
    summary: `Sent a message again to ${users.length} partners who had not read it${emailed ? ` (${emailed} by email too)` : ''}`,
  });
  sendResponse(res, { statusCode: 201, message: 'Message sent', data: { batch, recipients: users.length, emailed, noAddress } });
});
