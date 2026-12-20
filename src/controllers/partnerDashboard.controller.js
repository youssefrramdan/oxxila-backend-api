// src/controllers/partnerDashboard.controller.js
//
// The partner's own dashboard (phase 2): home, money and withdrawing, levels, account, and the
// bell with team messages. Every builder takes the partner's User document, so the admin "open as
// the partner" preview shows exactly what the partner gets.
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import CommissionTransaction from '../models/CommissionTransaction.js';
import PartnerApplication from '../models/PartnerApplication.js';
import PartnerNotification from '../models/PartnerNotification.js';
import User from '../models/User.js';
import WithdrawalRequest from '../models/WithdrawalRequest.js';
import ApiError from '../utils/apiError.js';
import sendResponse from '../utils/apiResponse.js';
import { ensureReferralCoupon, inviteLink } from '../utils/loyalty.js';
import { levelStatus, monthOf, previousMonthOf, deliveredSalesByPartner } from '../utils/partnerLevels.js';
import { effectiveTabs, ownTabChoices } from '../utils/partnerView.js';
import {
  OPEN_WITHDRAWAL,
  activeBoost,
  baseRateFor,
  challengeBoard,
  evaluatePartner,
  getPartnerSettings,
  isPartner,
  maskName,
  partnerBalance,
  roundMoney,
  tierFor,
} from '../utils/partners.js';
import { normalizePhone } from '../utils/phoneNumber.js';
import { notifyWithdrawalRequested } from '../utils/partnerEmails.js';
import { methodView, NEW_METHOD_WAIT_MS } from './partners.controller.js';

const DAY = 24 * 60 * 60 * 1000;
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const orderRef = (id) => (id ? `OX-${String(id).slice(-5).toUpperCase()}` : null);

/** A partner, or one the team stopped (who still sees the dashboard and can withdraw). */
export const requirePartnerOrSuspended = (req, res, next) => {
  const status = req.user.partner?.status;
  if (isPartner(req.user) || status === 'suspended') return next();
  return next(new ApiError('This account is not a partner', 403, { code: 'NOT_PARTNER' }));
};

const rowState = (status) => (status === 'pending' ? 'onway' : status === 'reversed' ? 'cancelled' : 'available');

// ── Home ──

/** Delivered sales per Cairo month for the last `count` months (oldest first). */
export const monthlyDelivered = async (partnerId, count = 5, now = new Date()) => {
  const months = [];
  let cursor = monthOf(now);
  for (let i = 0; i < count; i += 1) {
    months.unshift(cursor);
    cursor = monthOf(new Date(+cursor.start - 1));
  }
  const rows = await CommissionTransaction.aggregate([
    { $match: { partner: oid(partnerId), kind: 'order', status: 'available', availableAt: { $gte: months[0].start, $lt: months.at(-1).end } } },
    { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$availableAt', timezone: 'Africa/Cairo' } }, sales: { $sum: '$base' } } },
  ]);
  return months.map((m) => ({ month: m.key, sales: roundMoney(rows.find((r) => r._id === m.key)?.sales ?? 0) }));
};

/** The rate the partner earns now, and where it comes from. */
const rateView = async (user, settings) => {
  const boost = await activeBoost(user._id);
  const tierOn = Boolean(settings.partnersHub?.tiersEnabled);
  const tier = tierOn ? tierFor(user, settings) : null;
  const personal = user.partner?.commissionRate ?? null;
  const base = baseRateFor(user, settings);
  return {
    base,
    boost: boost.boost,
    boostUntil: boost.until,
    total: roundMoney(base + boost.boost),
    levelRate: tier?.commissionRate ?? null,
    personal,
    /** What the base rate comes from: the level, the partner's own number, or the programme default. */
    source: personal != null && (!tier || personal > tier.commissionRate) ? 'personal' : tier ? 'level' : 'default',
  };
};

const recentOrders = async (partnerId, limit) => {
  const rows = await CommissionTransaction.find({ partner: partnerId, kind: 'order' })
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate('buyer', 'name')
    .populate('order', 'orderStatus deliveredAt createdAt')
    .lean();
  return rows.map((row) => ({
    _id: row._id,
    orderId: row.order?._id ?? row.order ?? null,
    orderRef: orderRef(row.order?._id ?? row.order),
    createdAt: row.createdAt,
    deliveredAt: row.order?.deliveredAt ?? null,
    customer: maskName(row.buyer?.name),
    base: row.base,
    rate: row.rate,
    commission: row.amount,
    /** onway = not delivered yet · available = delivered, commission is yours · cancelled = order cancelled or returned */
    state: rowState(row.status),
  }));
};

/** The "you moved up" dialog: shown once, for two weeks after the move. */
const levelUpNotice = (user, settings) => {
  const { tierSince, tierFrom, tierSeenAt, tier } = user.partner ?? {};
  if (!settings.partnersHub?.tiersEnabled || !tierSince || !tierFrom) return null;
  if (Date.now() - +new Date(tierSince) > 14 * DAY) return null;
  if (tierSeenAt && +new Date(tierSeenAt) >= +new Date(tierSince)) return null;
  const from = settings.partnerTiers.find((t) => t.key === tierFrom);
  const to = settings.partnerTiers.find((t) => t.key === tier);
  if (!from || !to || to.minMonthlySales <= from.minMonthlySales) return null;
  return {
    from: { key: from.key, nameAr: from.nameAr, nameEn: from.nameEn, commissionRate: from.commissionRate },
    to: { key: to.key, nameAr: to.nameAr, nameEn: to.nameEn, commissionRate: to.commissionRate },
    at: tierSince,
    keptUntil: user.partner.tierKeptUntil ?? null,
  };
};

export const buildHome = async (user) => {
  const settings = await getPartnerSettings();
  const suspended = !isPartner(user);
  const month = monthOf();
  const lastMonth = previousMonthOf();
  const tabsBoard = effectiveTabs(user, settings);
  // What a new or paid prize changes: the balance, the boost in the rate, and the challenge cards.
  const withPrizes = () => Promise.all([
    partnerBalance(user._id),
    rateView(user, settings),
    tabsBoard.challenges ? challengeBoard(user) : [],
  ]);
  const { homeExtras } = await import('../utils/partnerCampaigns.js');
  // Everything is read at once; the prizes part is read again only when the recount changed something.
  const [changed, prizes, coupon, extras, level, months, placed, ordersEver, orders, lastSales] = await Promise.all([
    suspended ? false : evaluatePartner(user._id),
    withPrizes(),
    ensureReferralCoupon(user),
    homeExtras(user, user.partner?.locale === 'en' ? 'en' : 'ar'),
    levelStatus(user, settings),
    monthlyDelivered(user._id),
    CommissionTransaction.aggregate([
      { $match: { partner: oid(user._id), kind: 'order', status: { $ne: 'reversed' }, createdAt: { $gte: month.start, $lt: month.end } } },
      { $group: { _id: null, orders: { $sum: 1 }, sales: { $sum: '$base' } } },
    ]),
    CommissionTransaction.countDocuments({ partner: user._id, kind: 'order' }),
    recentOrders(user._id, 8),
    deliveredSalesByPartner(lastMonth.start, lastMonth.end, [user._id]),
  ]);
  const [balance, rate, board] = changed ? await withPrizes() : prizes;
  const delivered = level.monthSales;
  const previous = lastSales.get(String(user._id)) ?? 0;
  const challenges = board.slice(0, 3);
  const levelUp = levelUpNotice(user, settings);
  return {
    state: suspended ? 'suspended' : 'active',
    flags: {
      isNew: !user.partner?.portalActivatedAt,
      noSales: ordersEver === 0,
      suspended,
      levelWarning: Boolean(level.warning),
      personalRate: rate.source === 'personal',
      levelUp: Boolean(levelUp),
    },
    suspension: suspended ? { reason: user.partner?.suspendReason ?? '', at: user.partner?.suspendedAt ?? null } : null,
    name: user.name,
    code: coupon.code,
    link: inviteLink(coupon.code),
    discount: { type: coupon.discountType, value: coupon.discountValue },
    rate,
    balance: {
      available: balance.available,
      onTheWay: balance.pending,
      withdrawn: balance.withdrawn,
      inWithdrawal: balance.inWithdrawal,
      earned: balance.earned,
    },
    minWithdrawal: settings.partnerMinWithdrawal,
    payoutDays: settings.partnerPayoutDays ?? 3,
    month: {
      key: month.key,
      start: month.start,
      end: month.end,
      /** Delivered this month: what level progress counts. */
      sales: delivered,
      /** Placed with the code this month and not cancelled. */
      placedSales: roundMoney(placed[0]?.sales ?? 0),
      orders: placed[0]?.orders ?? 0,
      previousSales: previous,
      changePercent: previous > 0 ? Math.round(((delivered - previous) / previous) * 100) : null,
    },
    months,
    level,
    levelUp,
    challenges,
    todo: extras.todo,
    banner: extras.banner,
    recentOrders: orders,
    tabs: tabsBoard,
    view: user.partner?.view || 'full',
  };
};

/** @route GET /api/v1/partners/me/home */
export const getHome = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Home', data: await buildHome(req.user) });
});

/** @route POST /api/v1/partners/me/level-seen — the partner closed the "you moved up" dialog. */
export const markLevelSeen = asyncHandler(async (req, res) => {
  await User.updateOne({ _id: req.user._id }, { $set: { 'partner.tierSeenAt': new Date() } }, { timestamps: false });
  sendResponse(res, { message: 'Saved' });
});

// ── Levels ──

export const buildLevels = async (user) => {
  const settings = await getPartnerSettings();
  const [level, rate] = await Promise.all([levelStatus(user, settings), rateView(user, settings)]);
  const discount = (await ensureReferralCoupon(user)).discountValue;
  return { ...level, rate, discount, tabs: effectiveTabs(user, settings) };
};

/** @route GET /api/v1/partners/me/levels */
export const getLevels = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Levels', data: await buildLevels(req.user) });
});

// ── Money ──

const WITHDRAW_FILTERS = ['all', 'onway', 'available', 'withdrawals'];

const ledgerRow = (row) => ({
  _id: row._id,
  type: row.kind,
  at: row.createdAt,
  amount: row.amount,
  state: rowState(row.status),
  note: row.note || '',
  orderId: row.order?._id ?? null,
  orderRef: orderRef(row.order?._id),
  orderState: row.order?.orderStatus ?? null,
  deliveredAt: row.order?.deliveredAt ?? null,
  availableAt: row.availableAt,
  base: row.base,
  rate: row.rate,
  // A boost campaign pays a higher rate on some lines: show the blended rate as rate + extra.
  boost: row.lines?.length && row.base > 0 ? Math.max(0, Math.round((row.amount / row.base * 100 - (row.rate ?? 0)) * 10) / 10) : row.boost,
  customer: row.buyer ? maskName(row.buyer.name) : null,
  challenge: row.award?.challenge ? { nameAr: row.award.challenge.nameAr, nameEn: row.award.challenge.nameEn } : null,
  reference: null,
  method: null,
  dueAt: null,
});

const withdrawalRow = (w, payoutDays) => ({
  _id: w._id,
  type: 'withdrawal',
  at: w.createdAt,
  amount: -w.amount,
  /** requested → approved → paid, or rejected */
  state: { pending: 'requested', approved: 'approved', paid: 'paid', rejected: 'rejected' }[w.status],
  note: w.status === 'rejected' ? w.adminNote : '',
  orderId: null,
  orderRef: null,
  orderState: null,
  deliveredAt: null,
  availableAt: null,
  base: null,
  rate: null,
  boost: 0,
  customer: null,
  challenge: null,
  reference: w.reference || null,
  method: { type: w.method?.type, last4: String(w.method?.account || '').slice(-4) },
  dueAt: ['pending', 'approved'].includes(w.status) ? new Date(+w.createdAt + payoutDays * DAY) : null,
  paidAt: w.paidAt,
  canCancel: w.status === 'pending',
});

export const buildMoney = async (user, { filter = 'all', page = 1, limit = 20 } = {}) => {
  const settings = await getPartnerSettings();
  const payoutDays = settings.partnerPayoutDays ?? 3;
  const take = page * limit;
  const ledgerFilter = { partner: user._id };
  if (filter === 'onway') ledgerFilter.status = 'pending';
  if (filter === 'available') ledgerFilter.status = { $in: ['available', 'holding'] };
  const wantLedger = filter !== 'withdrawals';
  const wantWithdrawals = filter === 'all' || filter === 'withdrawals';

  const [balance, ledger, ledgerTotal, withdrawals, withdrawalTotal, open] = await Promise.all([
    partnerBalance(user._id),
    wantLedger
      ? CommissionTransaction.find(ledgerFilter)
          .sort({ createdAt: -1 })
          .limit(take)
          .populate('buyer', 'name')
          .populate('order', 'orderStatus deliveredAt')
          .populate({ path: 'award', select: 'challenge', populate: { path: 'challenge', select: 'nameAr nameEn' } })
          .lean()
      : [],
    wantLedger ? CommissionTransaction.countDocuments(ledgerFilter) : 0,
    wantWithdrawals ? WithdrawalRequest.find({ partner: user._id }).sort({ createdAt: -1 }).limit(take).lean() : [],
    wantWithdrawals ? WithdrawalRequest.countDocuments({ partner: user._id }) : 0,
    WithdrawalRequest.findOne({ partner: user._id, status: { $in: OPEN_WITHDRAWAL } }).sort({ createdAt: -1 }).lean(),
  ]);
  const merged = [...ledger.map(ledgerRow), ...withdrawals.map((w) => withdrawalRow(w, payoutDays))].sort((a, b) => +new Date(b.at) - +new Date(a.at));
  const total = ledgerTotal + withdrawalTotal;
  const methods = (user.partner?.payoutMethods ?? []).map(methodView);
  return {
    state: isPartner(user) ? 'active' : 'suspended',
    balance: { available: balance.available, onTheWay: balance.pending, withdrawn: balance.withdrawn, inWithdrawal: balance.inWithdrawal, earned: balance.earned },
    minWithdrawal: settings.partnerMinWithdrawal,
    payoutDays,
    /** false when the balance is under the minimum or a request is already open */
    canWithdraw: balance.available >= settings.partnerMinWithdrawal && !open,
    shortBy: balance.available >= settings.partnerMinWithdrawal ? 0 : roundMoney(settings.partnerMinWithdrawal - balance.available),
    openWithdrawal: open ? withdrawalRow(open, payoutDays) : null,
    payoutMethods: methods,
    filter,
    rows: merged.slice((page - 1) * limit, page * limit),
    page,
    limit,
    total,
    pages: Math.max(1, Math.ceil(total / limit)),
  };
};

/** @route GET /api/v1/partners/me/money?filter=all|onway|available|withdrawals&page&limit */
export const getMoney = asyncHandler(async (req, res) => {
  const filter = WITHDRAW_FILTERS.includes(req.query.filter) ? req.query.filter : 'all';
  const page = Math.max(1, Math.min(50, Number.parseInt(req.query.page, 10) || 1));
  const limit = Math.max(5, Math.min(50, Number.parseInt(req.query.limit, 10) || 20));
  sendResponse(res, { message: 'Money', data: await buildMoney(req.user, { filter, page, limit }) });
});

// One withdrawal at a time per partner inside this process; the count check below covers other processes.
const locks = new Map();
const withLock = async (key, work) => {
  while (locks.has(key)) await locks.get(key).catch(() => {});
  const running = work();
  locks.set(key, running);
  try {
    return await running;
  } finally {
    if (locks.get(key) === running) locks.delete(key);
  }
};

/**
 * @route POST /api/v1/partners/me/withdraw { amount, methodId }
 * Works for a stopped partner too: earned money stays theirs.
 */
export const withdraw = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const amount = roundMoney(req.body.amount);
  const fresh = await User.findById(req.user._id).select('name email partner');
  const method = fresh.partner.payoutMethods.find((m) => String(m._id) === String(req.body.methodId));
  if (!method) throw new ApiError('Choose where to send the money', 400, { code: 'NO_METHOD' });
  if (Date.now() - +new Date(method.addedAt) < NEW_METHOD_WAIT_MS) {
    throw new ApiError('A new payout method can be used 24 hours after it was added', 400, {
      code: 'METHOD_NEW',
      details: { usableAt: new Date(+new Date(method.addedAt) + NEW_METHOD_WAIT_MS) },
    });
  }
  if (amount < settings.partnerMinWithdrawal) {
    throw new ApiError(`The minimum withdrawal is ${settings.partnerMinWithdrawal} EGP`, 400, { code: 'BELOW_MINIMUM', details: { min: settings.partnerMinWithdrawal } });
  }
  const request = await withLock(String(fresh._id), async () => {
    if (await WithdrawalRequest.exists({ partner: fresh._id, status: { $in: OPEN_WITHDRAWAL } })) {
      throw new ApiError('You already have a withdrawal request in progress', 409, { code: 'OPEN_REQUEST' });
    }
    const balance = await partnerBalance(fresh._id);
    if (amount > balance.available) {
      throw new ApiError('The amount is more than your available balance', 400, { code: 'ABOVE_BALANCE', details: { available: balance.available } });
    }
    const created = await WithdrawalRequest.create({
      partner: fresh._id,
      amount,
      method: { type: method.type, account: method.account, holderName: method.holderName, bankName: method.bankName, provider: method.provider },
    });
    // Two processes at once: the older request wins, the newer one is withdrawn.
    const open = await WithdrawalRequest.find({ partner: fresh._id, status: { $in: OPEN_WITHDRAWAL } }).sort({ createdAt: 1, _id: 1 }).select('_id').lean();
    if (open.length > 1 && String(open[0]._id) !== String(created._id)) {
      await WithdrawalRequest.deleteOne({ _id: created._id });
      throw new ApiError('You already have a withdrawal request in progress', 409, { code: 'OPEN_REQUEST' });
    }
    return created;
  });
  void notifyWithdrawalRequested({ user: fresh, request });
  const payoutDays = settings.partnerPayoutDays ?? 3;
  sendResponse(res, {
    statusCode: 201,
    message: 'Withdrawal requested',
    data: { ...withdrawalRow(request.toObject(), payoutDays), balance: await partnerBalance(fresh._id) },
  });
});

// ── Account ──

const socialOf = async (user) => {
  const application = await PartnerApplication.findOne({ user: user._id, status: 'approved' }).sort({ createdAt: -1 }).select('instagram facebook whatsapp').lean();
  return {
    instagram: user.partner?.instagram || application?.instagram || '',
    facebook: user.partner?.facebook || application?.facebook || '',
  };
};

export const buildAccount = async (user) => {
  const coupon = await ensureReferralCoupon(user);
  const fullUser = await User.findById(user._id).select('+password passwordChangedAt name email phone createdAt authProvider').lean();
  const social = await socialOf(user);
  return {
    name: fullUser.name,
    email: /@oauth\./i.test(fullUser.email) ? '' : fullUser.email,
    phone: fullUser.phone || '',
    since: user.partner?.since ?? null,
    code: coupon.code,
    ...social,
    locale: user.partner?.locale || 'ar',
    emailPrefs: { campaigns: user.partner?.emailPrefs?.campaigns !== false, challenges: user.partner?.emailPrefs?.challenges !== false },
    /** false = signs in with Google or Facebook, so there is no password to change */
    hasPassword: Boolean(fullUser.password),
    passwordChangedAt: fullUser.passwordChangedAt ?? null,
    payoutMethods: (user.partner?.payoutMethods ?? []).map(methodView),
    minWithdrawal: (await getPartnerSettings()).partnerMinWithdrawal,
    state: isPartner(user) ? 'active' : 'suspended',
  };
};

/** @route GET /api/v1/partners/me/account */
export const getAccount = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Account', data: await buildAccount(req.user) });
});

/** @route PUT /api/v1/partners/me/account { instagram?, facebook?, phone?, locale?, emailPrefs? } */
export const updateAccount = asyncHandler(async (req, res) => {
  const set = {};
  const { instagram, facebook, phone, locale, emailPrefs } = req.body;
  if (instagram !== undefined) set['partner.instagram'] = String(instagram).trim();
  if (facebook !== undefined) set['partner.facebook'] = String(facebook).trim();
  if (locale !== undefined) set['partner.locale'] = locale;
  if (emailPrefs?.campaigns !== undefined) set['partner.emailPrefs.campaigns'] = Boolean(emailPrefs.campaigns);
  if (emailPrefs?.challenges !== undefined) set['partner.emailPrefs.challenges'] = Boolean(emailPrefs.challenges);
  if (phone !== undefined) {
    const normalized = normalizePhone(phone);
    if (!/^01[0125]\d{8}$/.test(normalized)) throw new ApiError('Enter an Egyptian mobile number (11 digits)', 400);
    set.phone = normalized;
  }
  if (!Object.keys(set).length) throw new ApiError('Nothing to save', 400);
  const user = await User.findById(req.user._id);
  user.set(set);
  await user.save();
  sendResponse(res, { message: 'Saved', data: await buildAccount(user) });
});

// ── Notifications and team messages ──

/** @route GET /api/v1/partners/me/notifications/:id — one line; a team message is read here. */
export const getNotification = asyncHandler(async (req, res) => {
  const row = await PartnerNotification.findOneAndUpdate(
    { _id: req.params.id, partner: req.user._id },
    { $set: { readAt: new Date() } },
    { returnDocument: 'after' }
  ).lean();
  if (!row) throw new ApiError('Not found', 404);
  sendResponse(res, { message: 'Notification', data: { _id: row._id, type: row.type, params: row.params, read: true, createdAt: row.createdAt } });
});

/** @route GET /api/v1/partners/me/notifications/unread — the number on the bell. */
export const unreadCount = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Unread', data: { unread: await PartnerNotification.countDocuments({ partner: req.user._id, readAt: null }) } });
});
