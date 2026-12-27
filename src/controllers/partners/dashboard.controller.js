// src/controllers/partners/dashboard.controller.js
//
// The partner's own dashboard (phase 2): home, money and withdrawing, levels, account, and the
// bell with team messages. Every builder takes the partner's User document, so the admin "open as
// the partner" preview shows exactly what the partner gets.
import asyncHandler from 'express-async-handler';
import PartnerNotification from '../../models/PartnerNotification.js';
import User from '../../models/User.js';
import WithdrawalRequest from '../../models/WithdrawalRequest.js';
import { buildHome, buildLevels, buildMoney, buildAccount, withdrawalRow } from '../../services/partners/dashboard.js';
import { isDemoPartner } from '../../services/partners/demo.js';
import { messageRow } from '../../services/partners/messages.js';
import { notifyWithdrawalRequested } from '../../services/partners/emails.js';
import { tell } from '../../services/partners/campaigns/basics.js';
import { saveContactEmail } from '../../services/partners/addresses.js';
import { NEW_METHOD_WAIT_MS } from '../../services/partners/payouts.js';
import { accountsToSave, afterInstagram } from '../../services/partners/accounts.js';
import { OPEN_WITHDRAWAL, getPartnerSettings, isPartner, partnerBalance, roundMoney } from '../../services/partners/program.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';
import { normalizePhone } from '../../utils/phoneNumber.js';



/** A partner, or one the team stopped (who still sees the dashboard and can withdraw). */
export const requirePartnerOrSuspended = (req, res, next) => {
  const status = req.user.partner?.status;
  if (isPartner(req.user) || status === 'suspended') return next();
  return next(new ApiError('This account is not a partner', 403, { code: 'NOT_PARTNER' }));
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

/** @route GET /api/v1/partners/me/levels */
export const getLevels = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Levels', data: await buildLevels(req.user) });
});

// ── Money ──

const WITHDRAW_FILTERS = ['all', 'onway', 'holding', 'available', 'withdrawals'];

/** @route GET /api/v1/partners/me/money?filter=all|onway|holding|available|withdrawals&page&limit */
export const getMoney = asyncHandler(async (req, res) => {
  const filter = WITHDRAW_FILTERS.includes(req.query.filter) ? req.query.filter : 'all';
  const page = Math.max(1, Math.min(50, Number.parseInt(req.query.page, 10) || 1));
  const limit = Math.max(5, Math.min(50, Number.parseInt(req.query.limit, 10) || 20));
  sendResponse(res, { message: 'Money', data: await buildMoney(req.user, { filter, page, limit }) });
});

// One withdrawal at a time per partner inside this process; the unique `openKey` covers other processes.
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
    // `openKey` is unique: of two processes at once, one gets the request.
    return WithdrawalRequest.create({
      partner: fresh._id,
      openKey: String(fresh._id),
      amount,
      method: { type: method.type, account: method.account, holderName: method.holderName, bankName: method.bankName, provider: method.provider },
      demo: await isDemoPartner(fresh._id),
    });
  }).catch((error) => {
    throw error?.code === 11000 ? new ApiError('You already have a withdrawal request in progress', 409, { code: 'OPEN_REQUEST' }) : error;
  });
  const payoutDays = settings.partnerPayoutDays ?? 3;
  void notifyWithdrawalRequested({ user: fresh, request });
  void tell(fresh._id, 'withdrawalRequested', { params: { amount, days: payoutDays }, mail: { amount, payoutDays } });
  sendResponse(res, {
    statusCode: 201,
    message: 'Withdrawal requested',
    data: { ...withdrawalRow(request.toObject(), payoutDays), balance: await partnerBalance(fresh._id) },
  });
});

// ── Account ──

/** @route GET /api/v1/partners/me/account */
export const getAccount = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Account', data: await buildAccount(req.user) });
});

/** @route PUT /api/v1/partners/me/account { instagram?, facebook?, tiktok?, phone?, locale?, emailPrefs? } */
export const updateAccount = asyncHandler(async (req, res) => {
  const set = {};
  const { instagram, facebook, tiktok, phone, locale, emailPrefs, contactEmail } = req.body;
  Object.assign(set, await accountsToSave(req.user._id, { instagram, facebook, tiktok }));
  if (locale !== undefined) set['partner.locale'] = locale;
  for (const key of ['campaigns', 'challenges', 'tips']) if (emailPrefs?.[key] !== undefined) set[`partner.emailPrefs.${key}`] = Boolean(emailPrefs[key]);
  if (phone !== undefined) {
    const normalized = normalizePhone(phone);
    if (!/^01[0125]\d{8}$/.test(normalized)) throw new ApiError('Enter an Egyptian mobile number (11 digits)', 400);
    set.phone = normalized;
  }
  if (contactEmail !== undefined) await saveContactEmail(req.user, contactEmail);
  else if (!Object.keys(set).length) throw new ApiError('Nothing to save', 400);
  const user = await User.findById(req.user._id);
  const before = user.partner.instagram;
  user.set(set);
  await user.save();
  if (user.partner.instagram !== before) void afterInstagram(user._id, user.partner.instagram, await getPartnerSettings());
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

/** @route GET /api/v1/partners/me/messages?page — team messages, important unread first, then newest. */
export const listMessages = asyncHandler(async (req, res) => {
  const limit = 15;
  const page = Math.max(1, Math.min(100, Number.parseInt(req.query.page, 10) || 1));
  const match = { partner: req.user._id, type: 'message' };
  const [total, unread, rows] = await Promise.all([
    PartnerNotification.countDocuments(match),
    PartnerNotification.countDocuments({ ...match, readAt: null }),
    PartnerNotification.aggregate([
      { $match: match },
      { $addFields: { rank: { $cond: [{ $and: [{ $eq: ['$readAt', null] }, { $eq: ['$params.important', true] }] }, 0, 1] } } },
      { $sort: { rank: 1, createdAt: -1, _id: -1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
    ]),
  ]);
  sendResponse(res, { message: 'Messages', data: { rows: rows.map(messageRow), unread, page, pages: Math.max(1, Math.ceil(total / limit)) } });
});

/** @route POST /api/v1/partners/me/messages/:id/read — one team message was opened. */
export const readMessage = asyncHandler(async (req, res) => {
  const row = await PartnerNotification.findOneAndUpdate(
    { _id: req.params.id, partner: req.user._id, type: 'message', readAt: null },
    { $set: { readAt: new Date() } },
    { returnDocument: 'after' }
  ).lean();
  if (!row && !(await PartnerNotification.exists({ _id: req.params.id, partner: req.user._id, type: 'message' }))) throw new ApiError('Not found', 404);
  sendResponse(res, { message: 'Read' });
});

/** @route GET /api/v1/partners/me/notifications/unread — the number on the bell. */
export const unreadCount = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Unread', data: { unread: await PartnerNotification.countDocuments({ partner: req.user._id, readAt: null }) } });
});
