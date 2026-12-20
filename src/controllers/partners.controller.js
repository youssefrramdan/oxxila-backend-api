// src/controllers/partners.controller.js
//
// Certified partners: the partner's own tab (/me), and the dashboard (partners, challenges,
// withdrawals, reports + Excel export).
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import ChallengeAward from '../models/ChallengeAward.js';
import Coupon from '../models/Coupon.js';
import CommissionTransaction from '../models/CommissionTransaction.js';
import Order from '../models/Order.js';
import PartnerChallenge from '../models/PartnerChallenge.js';
import User from '../models/User.js';
import WithdrawalRequest from '../models/WithdrawalRequest.js';
import ApiError from '../utils/apiError.js';
import sendResponse from '../utils/apiResponse.js';
import { recordAdminActivity } from '../utils/adminActivity.js';
import { ensureReferralCoupon, inviteLink } from '../utils/loyalty.js';
import {
  OPEN_WITHDRAWAL,
  activeBoost,
  periodWindow,
  applyPartnerDiscount,
  baseRateFor,
  challengeBoard,
  evaluatePartner,
  getPartnerSettings,
  isPartner,
  maskName,
  partnerBalance,
  roundMoney,
} from '../utils/partners.js';
import { formatReportPeriodIso, resolveReportDateRange } from '../utils/reportDateRange.js';
import { notifyWithdrawalRequested, notifyWithdrawalUpdated, notifyPayoutMethodAdded } from '../utils/partnerEmails.js';
import { buildPartnersWorkbook } from '../utils/partnersExcel.js';
import { canSeePartnerMoney } from '../utils/partnerPermissions.js';
import { notifyPartner } from '../utils/notifyPartner.js';

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const DAY = 24 * 60 * 60 * 1000;
// A new payout method works right away (the 24-hour wait was dropped).
export const NEW_METHOD_WAIT_MS = 0;
// Commission is available as soon as the order is delivered (no hold period); the withdrawal
// email comes from PARTNER_WITHDRAWAL_EMAIL in .env, not from these settings.
const SETTINGS_FIELDS = ['partnerCommissionRate', 'partnerMinWithdrawal', 'partnerSelfCommission', 'partnerPayoutDays'];
const pick = (body, keys) =>
  Object.fromEntries(keys.filter((key) => body?.[key] !== undefined).map((key) => [key, body[key]]));

const publicSettings = (s) => ({
  partnerCommissionRate: s.partnerCommissionRate,
  partnerMinWithdrawal: s.partnerMinWithdrawal,
  partnerSelfCommission: s.partnerSelfCommission,
  referralDiscountType: s.referralDiscountType,
  referralDiscountValue: s.referralDiscountValue,
  partnerPayoutDays: s.partnerPayoutDays ?? 3,
  applicationsOpen: Boolean(s.partnersHub?.applicationsOpen),
  reviewDays: s.partnersHub?.reviewDays ?? 3,
  reapplyDays: s.partnersHub?.reapplyDays ?? 30,
});

export const methodView = (m) => ({
  _id: m._id,
  type: m.type,
  account: m.account,
  holderName: m.holderName,
  bankName: m.bankName,
  provider: m.provider,
  addedAt: m.addedAt,
  usableAt: new Date(+new Date(m.addedAt) + NEW_METHOD_WAIT_MS),
});

/** Orders placed with the partner's code (most recent first) with their commission row. */
const codeOrders = async (partnerId, { limit = 50, mask = true } = {}) => {
  const rows = await CommissionTransaction.find({ partner: partnerId, kind: 'order' })
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate('buyer', 'name')
    .populate('order', 'orderStatus createdAt')
    .lean();
  return rows.map((row) => ({
    _id: row._id,
    orderId: row.order?._id ?? null,
    orderStatus: row.order?.orderStatus ?? null,
    customer: mask ? maskName(row.buyer?.name) : row.buyer?.name ?? '—',
    customerId: mask ? undefined : row.buyer?._id,
    base: row.base,
    rate: row.rate,
    boost: row.boost,
    amount: row.amount,
    status: row.status,
    availableAt: row.availableAt,
    createdAt: row.createdAt,
  }));
};

const ledger = (partnerId, limit = 60) =>
  CommissionTransaction.find({ partner: partnerId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate({ path: 'award', select: 'challenge level', populate: { path: 'challenge', select: 'nameAr nameEn' } })
    .populate('createdBy', 'name')
    .lean();

/** Totals for the partner page / admin page. */
const partnerOverview = async (user) => {
  const id = oid(user._id);
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const [balance, settings, boost, orderStats, customers, challengeCash] = await Promise.all([
    partnerBalance(user._id),
    getPartnerSettings(),
    activeBoost(user._id),
    CommissionTransaction.aggregate([
      { $match: { partner: id, kind: 'order', status: { $ne: 'reversed' } } },
      {
        $group: {
          _id: null,
          orders: { $sum: 1 },
          sales: { $sum: '$base' },
          monthOrders: { $sum: { $cond: [{ $gte: ['$createdAt', monthStart] }, 1, 0] } },
          monthAmount: { $sum: { $cond: [{ $gte: ['$createdAt', monthStart] }, '$amount', 0] } },
        },
      },
    ]),
    CommissionTransaction.distinct('buyer', { partner: id, kind: 'order', status: { $ne: 'reversed' } }),
    CommissionTransaction.aggregate([
      { $match: { partner: id, kind: 'challenge', status: { $ne: 'reversed' } } },
      { $group: { _id: null, amount: { $sum: '$amount' } } },
    ]),
  ]);
  const baseRate = baseRateFor(user, settings);
  return {
    balance,
    rate: { base: baseRate, boost: boost.boost, total: baseRate + boost.boost, boostUntil: boost.until, custom: user.partner?.commissionRate != null },
    minWithdrawal: settings.partnerMinWithdrawal,
      orderCount: orderStats[0]?.orders ?? 0,
    sales: roundMoney(orderStats[0]?.sales ?? 0),
    monthOrders: orderStats[0]?.monthOrders ?? 0,
    monthCommission: roundMoney(orderStats[0]?.monthAmount ?? 0),
    customers: customers.filter(Boolean).length,
    challengeEarnings: roundMoney(challengeCash[0]?.amount ?? 0),
  };
};

/** Last 6 months of commission for the small chart. */
const monthlySeries = async (partnerId) => {
  const since = new Date();
  since.setUTCMonth(since.getUTCMonth() - 5, 1);
  since.setUTCHours(0, 0, 0, 0);
  const rows = await CommissionTransaction.aggregate([
    { $match: { partner: oid(partnerId), status: { $ne: 'reversed' }, amount: { $gt: 0 }, createdAt: { $gte: since } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: 'Africa/Cairo' } },
        amount: { $sum: '$amount' },
        orders: { $sum: { $cond: [{ $eq: ['$kind', 'order'] }, 1, 0] } },
      },
    },
  ]);
  const out = [];
  for (let i = 0; i < 6; i += 1) {
    const d = new Date(since);
    d.setUTCMonth(since.getUTCMonth() + i);
    const key = d.toISOString().slice(0, 7);
    const row = rows.find((r) => r._id === key);
    out.push({ month: key, amount: roundMoney(row?.amount ?? 0), orders: row?.orders ?? 0 });
  }
  return out;
};

const requirePartner = async (req) => {
  const user = await User.findById(req.user._id).select('name email partner referralCode referralCoupon');
  if (!isPartner(user)) throw new ApiError('This account is not a certified partner', 403);
  return user;
};

// ── Partner (/me) ──

/** @route GET /api/v1/partners/me */
export const getMyPartner = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).select('name partner referralCode referralCoupon');
  if (!isPartner(user)) {
    return sendResponse(res, { message: 'Partner', data: { isPartner: false } });
  }
  await evaluatePartner(user._id);
  const coupon = await ensureReferralCoupon(user);
  const [overview, challenges, orders, history, withdrawals, series, awards] = await Promise.all([
    partnerOverview(user),
    challengeBoard(user),
    codeOrders(user._id, { limit: 30 }),
    ledger(user._id, 40),
    WithdrawalRequest.find({ partner: user._id }).sort({ createdAt: -1 }).limit(20).lean(),
    monthlySeries(user._id),
    ChallengeAward.countDocuments({
      partner: user._id,
      status: { $in: ['pending', 'confirmed'] },
      createdAt: { $gte: new Date(Date.now() - 31 * DAY) },
    }),
  ]);
  sendResponse(res, {
    message: 'Partner',
    data: {
      isPartner: true,
      since: user.partner.since,
      code: coupon?.code ?? null,
      link: coupon ? inviteLink(coupon.code) : null,
      discountType: coupon?.discountType,
      discountValue: coupon?.discountValue,
      ...overview,
      challengesWonThisMonth: awards,
      challenges,
      orders,
      history: history.map((row) => ({
        _id: row._id,
        kind: row.kind,
        amount: row.amount,
        status: row.status,
        rate: row.rate,
        availableAt: row.availableAt,
        note: row.note,
        challenge: row.award?.challenge ? { nameAr: row.award.challenge.nameAr, nameEn: row.award.challenge.nameEn } : null,
        createdAt: row.createdAt,
      })),
      withdrawals,
      payoutMethods: (user.partner.payoutMethods ?? []).map(methodView),
      series,
    },
  });
});

/** @route POST /api/v1/partners/me/payout-methods */
export const addPayoutMethod = asyncHandler(async (req, res) => {
  const user = await requirePartner(req);
  if ((user.partner.payoutMethods ?? []).length >= 5) throw new ApiError('You can save up to 5 payout methods', 400);
  const method = pick(req.body, ['type', 'account', 'holderName', 'bankName', 'provider']);
  user.partner.payoutMethods.push({ ...method, addedAt: new Date() });
  await user.save();
  void notifyPayoutMethodAdded({ user, method });
  const saved = user.partner.payoutMethods.at(-1);
  sendResponse(res, { statusCode: 201, message: 'Payout method added', data: methodView(saved) });
});

/** @route DELETE /api/v1/partners/me/payout-methods/:methodId */
export const removePayoutMethod = asyncHandler(async (req, res) => {
  const user = await requirePartner(req);
  const before = user.partner.payoutMethods.length;
  user.partner.payoutMethods = user.partner.payoutMethods.filter((m) => String(m._id) !== req.params.methodId);
  if (user.partner.payoutMethods.length === before) throw new ApiError('Payout method not found', 404);
  await user.save();
  sendResponse(res, { message: 'Payout method removed', data: null });
});

/** @route POST /api/v1/partners/me/withdrawals { amount, methodId } */
export const requestWithdrawal = asyncHandler(async (req, res) => {
  const user = await requirePartner(req);
  const settings = await getPartnerSettings();
  const amount = roundMoney(req.body.amount);
  const method = user.partner.payoutMethods.find((m) => String(m._id) === String(req.body.methodId));
  if (!method) throw new ApiError('Choose one of your payout methods', 400);
  if (Date.now() - +new Date(method.addedAt) < NEW_METHOD_WAIT_MS) {
    throw new ApiError('A new payout method can be used 24 hours after it was added', 400);
  }
  if (amount < settings.partnerMinWithdrawal) {
    throw new ApiError(`The minimum withdrawal is ${settings.partnerMinWithdrawal} EGP`, 400);
  }
  const open = await WithdrawalRequest.exists({ partner: user._id, status: { $in: OPEN_WITHDRAWAL } });
  if (open) throw new ApiError('You already have a withdrawal request in progress', 409);
  const balance = await partnerBalance(user._id);
  if (amount > balance.available) throw new ApiError('The amount is more than your available balance', 400);

  const request = await WithdrawalRequest.create({
    partner: user._id,
    amount,
    method: { type: method.type, account: method.account, holderName: method.holderName, bankName: method.bankName, provider: method.provider },
  });
  void notifyWithdrawalRequested({ user, request });
  sendResponse(res, { statusCode: 201, message: 'Withdrawal requested', data: request });
});

/** @route DELETE /api/v1/partners/me/withdrawals/:id — cancel while still pending. */
export const cancelMyWithdrawal = asyncHandler(async (req, res) => {
  const request = await WithdrawalRequest.findOneAndDelete({ _id: req.params.id, partner: req.user._id, status: 'pending' });
  if (!request) throw new ApiError('Only a pending request can be cancelled', 400);
  sendResponse(res, { message: 'Withdrawal cancelled', data: null });
});

// ── Admin: settings ──

export const getSettings = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Partner settings', data: publicSettings(await getPartnerSettings()) });
});

export const updateSettings = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  settings.set({ ...pick(req.body, SETTINGS_FIELDS), updatedBy: req.user._id });
  if (req.body.applicationsOpen !== undefined) settings.set('partnersHub.applicationsOpen', req.body.applicationsOpen);
  if (req.body.reviewDays !== undefined) settings.set('partnersHub.reviewDays', req.body.reviewDays);
  if (req.body.reapplyDays !== undefined) settings.set('partnersHub.reapplyDays', req.body.reapplyDays);
  await settings.save();
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'settings',
    resourceId: settings._id,
    resourceLabel: 'Partner settings',
    summary: 'Updated certified partner settings',
  });
  sendResponse(res, { message: 'Partner settings saved', data: publicSettings(settings) });
});

// ── Admin: partners ──

/** @route GET /api/v1/partners — every partner with totals. */
export const listPartners = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const partners = await User.find({ 'partner.isPartner': true })
    .select('name email phone referralCode partner.since partner.commissionRate partner.discountValue')
    .sort({ 'partner.since': -1 })
    .lean();
  const ids = partners.map((p) => p._id);
  const monthStart = periodWindow({ period: 'month' }).start;
  const isMonthOrder = { $and: [{ $eq: ['$kind', 'order'] }, { $gte: ['$createdAt', monthStart] }] };
  const [stats, open] = await Promise.all([
    CommissionTransaction.aggregate([
      { $match: { partner: { $in: ids }, status: { $ne: 'reversed' } } },
      {
        $group: {
          _id: '$partner',
          orders: { $sum: { $cond: [{ $eq: ['$kind', 'order'] }, 1, 0] } },
          sales: { $sum: { $cond: [{ $eq: ['$kind', 'order'] }, '$base', 0] } },
          earned: { $sum: { $cond: [{ $gt: ['$amount', 0] }, '$amount', 0] } },
          monthOrders: { $sum: { $cond: [isMonthOrder, 1, 0] } },
          monthSales: { $sum: { $cond: [isMonthOrder, '$base', 0] } },
        },
      },
    ]),
    WithdrawalRequest.aggregate([
      { $match: { partner: { $in: ids }, status: { $in: OPEN_WITHDRAWAL } } },
      { $group: { _id: '$partner', amount: { $sum: '$amount' } } },
    ]),
  ]);
  const [balances, boosts] = await Promise.all([
    Promise.all(ids.map((id) => partnerBalance(id))),
    Promise.all(ids.map((id) => activeBoost(id))),
  ]);
  const money = canSeePartnerMoney(req);
  sendResponse(res, {
    message: 'Partners',
    data: partners.map((p, i) => {
      const s = stats.find((row) => String(row._id) === String(p._id));
      return {
        _id: p._id,
        name: p.name,
        email: p.email,
        phone: p.phone,
        code: p.referralCode,
        since: p.partner?.since,
        portalInvitedAt: p.partner?.portalInvitedAt ?? null,
        portalActivatedAt: p.partner?.portalActivatedAt ?? null,
        rate: baseRateFor(p, settings),
        customRate: p.partner?.commissionRate != null,
        boost: boosts[i].boost,
        orders: s?.orders ?? 0,
        sales: roundMoney(s?.sales ?? 0),
        monthOrders: s?.monthOrders ?? 0,
        monthSales: roundMoney(s?.monthSales ?? 0),
        // Money only for admins who can read partner payouts.
        ...(money
          ? {
              earned: roundMoney(s?.earned ?? 0),
              pending: balances[i].pending,
              holding: balances[i].holding,
              available: balances[i].available,
              openWithdrawal: roundMoney(open.find((row) => String(row._id) === String(p._id))?.amount ?? 0),
            }
          : {}),
      };
    }),
  });
});

/** @route GET /api/v1/partners/users/:id — the partner block on the customer page. */
export const getPartnerDetail = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select('name email partner referralCode referralCoupon');
  if (!user) throw new ApiError('User not found', 404);
  const settings = await getPartnerSettings();
  const money = canSeePartnerMoney(req);
  const base = {
    isPartner: isPartner(user),
    since: user.partner?.since ?? null,
    commissionRate: user.partner?.commissionRate ?? null,
    discountValue: user.partner?.discountValue ?? null,
    notes: user.partner?.notes ?? '',
    defaults: publicSettings(settings),
    ...(money ? { payoutMethods: (user.partner?.payoutMethods ?? []).map(methodView) } : {}),
  };
  if (!isPartner(user)) {
    const hadHistory = money ? await CommissionTransaction.exists({ partner: user._id }) : false;
    return sendResponse(res, { message: 'Partner', data: { ...base, hadHistory: Boolean(hadHistory) } });
  }
  await evaluatePartner(user._id);
  const [overview, challenges, orders, history, withdrawals] = await Promise.all([
    partnerOverview(user),
    challengeBoard(user, { includeHidden: true }),
    codeOrders(user._id, { limit: 50, mask: false }),
    ledger(user._id, 60),
    WithdrawalRequest.find({ partner: user._id }).sort({ createdAt: -1 }).limit(20).lean(),
  ]);
  if (!money) {
    // No payouts permission: sales stay, every amount of money goes.
    const { balance, monthCommission, challengeEarnings, minWithdrawal, ...sales } = overview;
    return sendResponse(res, {
      message: 'Partner',
      data: {
        ...base,
        ...sales,
        code: user.referralCode,
        challenges,
        orders: orders.map(({ rate, boost, amount, availableAt, ...row }) => row),
        history: [],
        withdrawals: [],
      },
    });
  }
  sendResponse(res, {
    message: 'Partner',
    data: { ...base, ...overview, code: user.referralCode, challenges, orders, history, withdrawals },
  });
});

/** Write a partner's terms and keep their status, code and code discount in step. */
export async function savePartnerTerms(user, next, { source = 'admin' } = {}) {
  const wasPartner = isPartner(user);
  user.partner = user.partner ?? {};
  if (next.isPartner !== undefined) {
    user.partner.isPartner = Boolean(next.isPartner);
    if (next.isPartner && !wasPartner) {
      user.partner.since = new Date();
      user.partner.source = user.partner.source ?? source;
    }
    if (next.isPartner) {
      user.partner.status = 'active';
      user.partner.suspendedAt = null;
      user.partner.suspendReason = '';
    } else if (wasPartner) user.partner.status = 'suspended';
  }
  if (next.commissionRate !== undefined) user.partner.commissionRate = next.commissionRate === null ? null : Number(next.commissionRate);
  if (next.discountValue !== undefined) user.partner.discountValue = next.discountValue === null ? null : Number(next.discountValue);
  if (next.notes !== undefined) user.partner.notes = String(next.notes);
  if (next.tier !== undefined) user.partner.tier = next.tier;
  if (next.view !== undefined) user.partner.view = next.view;
  if (next.locale !== undefined) user.partner.locale = next.locale;
  await user.save();
  await ensureReferralCoupon(user);
  if (next.isPartner) await Coupon.updateOne({ _id: user.referralCoupon }, { $set: { isActive: true } });
  const fresh = await User.findById(user._id).select('partner referralCoupon').lean();
  await applyPartnerDiscount(fresh, await getPartnerSettings());
}

/** @route PUT /api/v1/partners/users/:id { isPartner, commissionRate, discountValue, notes } */
export const updatePartner = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select('name email role partner referralCode referralCoupon');
  if (!user) throw new ApiError('User not found', 404);
  if (user.role !== 'user') throw new ApiError('Only customer accounts can be partners', 400);
  const wasPartner = isPartner(user);
  const wantsTier = req.body.tier !== undefined && req.body.tier !== null && req.body.tier !== '';
  if (wantsTier) {
    const keys = ((await getPartnerSettings()).partnerTiers ?? []).map((t) => t.key);
    if (!keys.includes(String(req.body.tier))) throw new ApiError('Unknown level', 400);
  }
  await savePartnerTerms(user, pick(req.body, ['isPartner', 'commissionRate', 'discountValue', 'notes']));
  if (wantsTier) {
    if (!isPartner(user)) throw new ApiError('Levels apply to active partners only', 400);
    const { setTierByHand } = await import('../utils/partnerLevels.js');
    const done = await setTierByHand(user._id, String(req.body.tier));
    if (done.invalid) throw new ApiError('Unknown level', 400);
    if (done.changed) {
      recordAdminActivity(req, {
        tab: 'partners',
        action: 'update',
        resourceType: 'user',
        resourceId: user._id,
        resourceLabel: user.name || user.email,
        summary: `Set partner level to ${done.tier}`,
      });
    }
  }

  const nowPartner = isPartner(user);
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary:
      nowPartner && !wasPartner
        ? 'Made a certified partner'
        : !nowPartner && wasPartner
          ? 'Removed certified partner'
          : 'Updated certified partner terms',
  });
  if (nowPartner && !wasPartner) {
    const { notifyPartnerWelcome } = await import('../utils/partnerEmails.js');
    void notifyPartnerWelcome({ user });
  }
  sendResponse(res, { message: 'Partner saved', data: { isPartner: nowPartner } });
});

/** @route POST /api/v1/partners/users/:id/adjust { amount, note } — manual bonus or deduction. */
export const adjustPartner = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select('name email partner');
  if (!user) throw new ApiError('User not found', 404);
  const amount = roundMoney(req.body.amount);
  const note = String(req.body.note ?? '').trim();
  if (!amount) throw new ApiError('Enter a non-zero amount', 400);
  if (!note) throw new ApiError('A reason is required', 400);
  const row = await CommissionTransaction.create({
    partner: user._id,
    kind: amount > 0 ? 'bonus' : 'deduction',
    amount,
    status: 'available',
    note,
    createdBy: req.user._id,
  });
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: `${amount > 0 ? 'Partner bonus' : 'Partner deduction'} ${Math.abs(amount)} EGP (${note})`,
  });
  void notifyPartner('adjustment', { userId: user._id, params: { amount, note } });
  sendResponse(res, { statusCode: 201, message: 'Saved', data: { row, balance: await partnerBalance(user._id) } });
});

/** @route PUT /api/v1/partners/users/:id/challenges/:challengeId { hidden } */
export const setChallengeVisibility = asyncHandler(async (req, res) => {
  const hidden = Boolean(req.body.hidden);
  const update = hidden
    ? { $addToSet: { 'partner.hiddenChallenges': oid(req.params.challengeId) } }
    : { $pull: { 'partner.hiddenChallenges': oid(req.params.challengeId) } };
  const user = await User.findByIdAndUpdate(req.params.id, update, { returnDocument: 'after' }).select('name email');
  if (!user) throw new ApiError('User not found', 404);
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: `${hidden ? 'Hid' : 'Showed'} a partner challenge`,
  });
  sendResponse(res, { message: 'Saved', data: { hidden } });
});

// ── Admin: challenges ──

const CHALLENGE_FIELDS = ['nameAr', 'nameEn', 'period', 'metric', 'levels', 'audience', 'partners', 'startsAt', 'endsAt', 'isActive', 'sortOrder'];

export const listChallenges = asyncHandler(async (req, res) => {
  const money = canSeePartnerMoney(req);
  const [list, won] = await Promise.all([
    PartnerChallenge.find().populate('partners', 'name referralCode').sort({ isActive: -1, sortOrder: 1, createdAt: -1 }).lean(),
    ChallengeAward.aggregate([
      { $match: { status: { $in: ['pending', 'confirmed'] } } },
      {
        $group: {
          _id: '$challenge',
          awards: { $sum: 1 },
          paid: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'confirmed'] }, { $eq: ['$rewardType', 'cash'] }] }, '$value', 0] } },
        },
      },
    ]),
  ]);
  const hiddenCounts = await User.aggregate([
    { $match: { 'partner.isPartner': true, 'partner.hiddenChallenges.0': { $exists: true } } },
    { $unwind: '$partner.hiddenChallenges' },
    { $group: { _id: '$partner.hiddenChallenges', count: { $sum: 1 } } },
  ]);
  sendResponse(res, {
    message: 'Challenges',
    data: list.map((c) => ({
      ...c,
      awards: won.find((w) => String(w._id) === String(c._id))?.awards ?? 0,
      ...(money ? { paid: won.find((w) => String(w._id) === String(c._id))?.paid ?? 0 } : {}),
      hiddenFor: hiddenCounts.find((h) => String(h._id) === String(c._id))?.count ?? 0,
    })),
  });
});

export const createChallenge = asyncHandler(async (req, res) => {
  const challenge = await PartnerChallenge.create({ ...pick(req.body, CHALLENGE_FIELDS), createdBy: req.user._id });
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'create',
    resourceType: 'partnerChallenge',
    resourceId: challenge._id,
    resourceLabel: challenge.nameEn,
    summary: `Created partner challenge "${challenge.nameEn}"`,
  });
  sendResponse(res, { statusCode: 201, message: 'Challenge created', data: challenge });
});

export const updateChallenge = asyncHandler(async (req, res) => {
  const challenge = await PartnerChallenge.findById(req.params.id);
  if (!challenge) throw new ApiError('Challenge not found', 404);
  challenge.set(pick(req.body, CHALLENGE_FIELDS));
  await challenge.save();
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'partnerChallenge',
    resourceId: challenge._id,
    resourceLabel: challenge.nameEn,
    summary: `Updated partner challenge "${challenge.nameEn}"`,
  });
  sendResponse(res, { message: 'Challenge updated', data: challenge });
});

/** Challenges that already paid someone are switched off, not deleted (history stays readable). */
export const deleteChallenge = asyncHandler(async (req, res) => {
  const challenge = await PartnerChallenge.findById(req.params.id);
  if (!challenge) throw new ApiError('Challenge not found', 404);
  const used = await ChallengeAward.exists({ challenge: challenge._id });
  if (used) {
    challenge.isActive = false;
    await challenge.save();
  } else {
    await challenge.deleteOne();
  }
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'delete',
    resourceType: 'partnerChallenge',
    resourceId: challenge._id,
    resourceLabel: challenge.nameEn,
    summary: used ? `Stopped partner challenge "${challenge.nameEn}"` : `Deleted partner challenge "${challenge.nameEn}"`,
  });
  sendResponse(res, { message: used ? 'Challenge stopped' : 'Challenge deleted', data: { archived: Boolean(used) } });
});

// ── Admin: withdrawals ──

export const listWithdrawals = asyncHandler(async (req, res) => {
  const filter = {};
  if (['pending', 'approved', 'paid', 'rejected'].includes(req.query.status)) filter.status = req.query.status;
  const list = await WithdrawalRequest.find(filter)
    .populate('partner', 'name email phone referralCode')
    .populate('processedBy', 'name')
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();
  const counts = await WithdrawalRequest.aggregate([{ $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }]);
  // Promise date, days late, and what the partner could still withdraw — for the "pay now" panel.
  const payoutDays = (await getPartnerSettings()).partnerPayoutDays ?? 3;
  const open = list.filter((w) => OPEN_WITHDRAWAL.includes(w.status));
  const balances = new Map(await Promise.all([...new Set(open.map((w) => String(w.partner?._id)))].map(async (id) => [id, (await partnerBalance(id)).available])));
  const enriched = list.map((w) => {
    const dueAt = new Date(+new Date(w.createdAt) + payoutDays * DAY);
    const isOpen = OPEN_WITHDRAWAL.includes(w.status);
    return {
      ...w,
      dueAt,
      lateDays: isOpen && dueAt < new Date() ? Math.ceil((Date.now() - +dueAt) / DAY) : 0,
      ...(isOpen ? { partnerAvailable: balances.get(String(w.partner?._id)) ?? 0 } : {}),
    };
  });
  sendResponse(res, { message: 'Withdrawals', data: { list: enriched, counts, payoutDays } });
});

const moveWithdrawal = (from, to) =>
  asyncHandler(async (req, res) => {
    const reference = String(req.body?.reference ?? '').trim();
    const note = String(req.body?.note ?? '').trim();
    if (to === 'paid' && !reference) throw new ApiError('Enter the transfer reference', 400);
    if (to === 'rejected' && !note) throw new ApiError('Write the reason for the partner', 400);
    const stamp = { approved: 'approvedAt', paid: 'paidAt', rejected: 'rejectedAt' }[to];
    const request = await WithdrawalRequest.findOneAndUpdate(
      { _id: req.params.id, status: { $in: from } },
      {
        $set: {
          status: to,
          [stamp]: new Date(),
          processedBy: req.user._id,
          ...(reference ? { reference } : {}),
          ...(note ? { adminNote: note } : {}),
        },
      },
      { returnDocument: 'after' }
    ).populate('partner', 'name email');
    if (!request) throw new ApiError('This request was already handled', 409);
    recordAdminActivity(req, {
      tab: 'partnerPayouts',
      action: 'update',
      resourceType: 'withdrawal',
      resourceId: request._id,
      resourceLabel: request.partner?.name ?? '',
      summary: `Withdrawal ${to}: ${request.amount} EGP${reference ? ` (ref ${reference})` : ''}`,
    });
    void notifyWithdrawalUpdated({ request });
    if (to === 'paid') void notifyPartner('withdrawalPaid', { userId: request.partner?._id, params: { amount: request.amount, reference } });
    if (to === 'rejected') void notifyPartner('withdrawalRejected', { userId: request.partner?._id, params: { amount: request.amount, reason: note } });
    sendResponse(res, { message: `Withdrawal ${to}`, data: request });
  });

export const approveWithdrawal = moveWithdrawal(['pending'], 'approved');
export const payWithdrawal = moveWithdrawal(['pending', 'approved'], 'paid');
export const rejectWithdrawal = moveWithdrawal(['pending', 'approved'], 'rejected');

// ── Admin: reports ──

const buildReport = async (query) => {
  const { start, end, periodDays } = resolveReportDateRange(query);
  const onlyPartner = query.partner && mongoose.isValidObjectId(query.partner) ? oid(query.partner) : null;
  const settings = await getPartnerSettings();
  const partners = await User.find(onlyPartner ? { _id: onlyPartner } : { 'partner.isPartner': true })
    .select('name email phone referralCode partner.since partner.commissionRate')
    .lean();
  const ids = partners.map((p) => p._id);
  const range = { createdAt: { $gte: start, $lte: end } };

  const [storeAgg, rows, withdrawals, awards] = await Promise.all([
    Order.aggregate([
      { $match: { ...range, orderStatus: { $nin: ['cancelled', 'returned'] }, paymentStatus: { $ne: 'refunded' }, pr: null } },
      { $group: { _id: null, orders: { $sum: 1 }, sales: { $sum: { $subtract: ['$subtotal', '$discountAmount'] } } } },
    ]),
    CommissionTransaction.find({ partner: { $in: ids }, ...range })
      .populate('buyer', 'name')
      .populate('order', 'orderStatus totalPrice')
      .populate({ path: 'award', select: 'challenge level', populate: { path: 'challenge', select: 'nameAr' } })
      .sort({ createdAt: -1 })
      .lean(),
    WithdrawalRequest.find({ partner: { $in: ids }, ...range }).populate('partner', 'name').sort({ createdAt: -1 }).lean(),
    ChallengeAward.find({ partner: { $in: ids }, ...range, status: { $ne: 'cancelled' } })
      .populate('challenge', 'nameAr')
      .populate('partner', 'name')
      .lean(),
  ]);
  const store = { orders: storeAgg[0]?.orders ?? 0, sales: roundMoney(storeAgg[0]?.sales ?? 0) };

  const ranking = partners
    .map((p) => {
      const mine = rows.filter((r) => String(r.partner) === String(p._id));
      const live = mine.filter((r) => r.status !== 'reversed');
      const orders = live.filter((r) => r.kind === 'order');
      const sales = roundMoney(orders.reduce((s, r) => s + (r.base || 0), 0));
      const commission = roundMoney(orders.reduce((s, r) => s + r.amount, 0));
      const challenges = roundMoney(live.filter((r) => r.kind === 'challenge').reduce((s, r) => s + r.amount, 0));
      const adjustments = roundMoney(live.filter((r) => ['bonus', 'deduction'].includes(r.kind)).reduce((s, r) => s + r.amount, 0));
      const paid = roundMoney(
        withdrawals.filter((w) => String(w.partner?._id) === String(p._id) && w.status === 'paid').reduce((s, w) => s + w.amount, 0)
      );
      return {
        _id: p._id,
        name: p.name,
        email: p.email,
        phone: p.phone,
        code: p.referralCode,
        rate: baseRateFor(p, settings),
        orders: orders.length,
        reversed: mine.filter((r) => r.kind === 'order' && r.status === 'reversed').length,
        customers: new Set(orders.map((r) => String(r.buyer?._id ?? ''))).size,
        sales,
        share: store.sales ? roundMoney((sales / store.sales) * 100) : 0,
        commission,
        challenges,
        adjustments,
        total: roundMoney(commission + challenges + adjustments),
        paid,
      };
    })
    .sort((a, b) => b.sales - a.sales);

  const totals = ranking.reduce(
    (t, r) => ({
      orders: t.orders + r.orders,
      sales: roundMoney(t.sales + r.sales),
      commission: roundMoney(t.commission + r.commission),
      challenges: roundMoney(t.challenges + r.challenges),
      total: roundMoney(t.total + r.total),
      paid: roundMoney(t.paid + r.paid),
    }),
    { orders: 0, sales: 0, commission: 0, challenges: 0, total: 0, paid: 0 }
  );

  // Sales / commission over the period: one bucket per Cairo day, or per week past 62 days.
  const cairoDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  const weekly = periodDays > 62;
  const bucketOf = (d) => {
    const day = cairoDay(d);
    if (!weekly) return day;
    const t = new Date(`${day}T00:00:00Z`);
    t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 1) % 7)); // weeks start on Saturday
    return t.toISOString().slice(0, 10);
  };
  const buckets = new Map();
  for (let t = new Date(`${cairoDay(start)}T00:00:00Z`); t <= end; t.setUTCDate(t.getUTCDate() + 1)) {
    const key = bucketOf(t);
    if (!buckets.has(key)) buckets.set(key, { date: key, sales: 0, commission: 0, orders: 0 });
  }
  for (const r of rows) {
    if (r.kind !== 'order' || r.status === 'reversed') continue;
    const b = buckets.get(bucketOf(r.createdAt));
    if (!b) continue;
    b.sales += r.base || 0;
    b.commission += r.amount || 0;
    b.orders += 1;
  }
  const series = [...buckets.values()].map((b) => ({ ...b, sales: roundMoney(b.sales), commission: roundMoney(b.commission) }));

  const challengeSummary = {
    count: awards.length,
    confirmed: awards.filter((a) => a.status === 'confirmed').length,
    cash: roundMoney(awards.filter((a) => a.rewardType === 'cash').reduce((sum, a) => sum + a.value, 0)),
    points: awards.filter((a) => a.rewardType === 'points').reduce((sum, a) => sum + a.value, 0),
    boosts: awards.filter((a) => a.rewardType === 'boost').length,
  };
  const withdrawalSummary = Object.fromEntries(
    ['pending', 'approved', 'paid', 'rejected'].map((st) => {
      const list = withdrawals.filter((w) => w.status === st);
      return [st, { count: list.length, amount: roundMoney(list.reduce((sum, w) => sum + w.amount, 0)) }];
    })
  );

  return {
    period: { ...formatReportPeriodIso(start, end), days: periodDays },
    interval: weekly ? 'weekly' : 'daily',
    series,
    challengeSummary,
    withdrawalSummary,
    store,
    totals: { ...totals, partners: ranking.length, share: store.sales ? roundMoney((totals.sales / store.sales) * 100) : 0 },
    ranking,
    orders: rows
      .filter((r) => r.kind === 'order')
      .map((r) => ({
        partner: partners.find((p) => String(p._id) === String(r.partner))?.name ?? '',
        orderId: r.order?._id ?? null,
        customer: r.buyer?.name ?? '—',
        base: r.base,
        rate: r.rate,
        amount: r.amount,
        status: r.status,
        orderStatus: r.order?.orderStatus ?? '',
        createdAt: r.createdAt,
      })),
    challenges: awards.map((a) => ({
      partner: a.partner?.name ?? '',
      challenge: a.challenge?.nameAr ?? '',
      level: a.level + 1,
      target: a.target,
      rewardType: a.rewardType,
      value: a.value,
      status: a.status,
      createdAt: a.createdAt,
    })),
    withdrawals: withdrawals.map((w) => ({
      partner: w.partner?.name ?? '',
      amount: w.amount,
      method: w.method?.type,
      account: w.method?.account,
      status: w.status,
      reference: w.reference,
      createdAt: w.createdAt,
      paidAt: w.paidAt,
    })),
  };
};

/** @route GET /api/v1/partners/reports?period|startDate&endDate[&partner] */
export const getPartnersReport = asyncHandler(async (req, res) => {
  const report = await buildReport(req.query);
  sendResponse(res, {
    message: 'Partners report',
    data: { ...report, orders: report.orders.slice(0, 200) },
  });
});

/** @route GET /api/v1/partners/reports/export — styled .xlsx (all partners or ?partner=id). */
export const exportPartnersReport = asyncHandler(async (req, res) => {
  const report = await buildReport(req.query);
  const single = req.query.partner ? report.ranking[0] : null;
  const workbook = await buildPartnersWorkbook(report, { single });
  const name = `partners${single ? `-${single.code || 'partner'}` : ''}-${report.period.start}-to-${report.period.end}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  await workbook.xlsx.write(res);
  res.end();
});
