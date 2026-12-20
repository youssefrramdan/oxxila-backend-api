// src/controllers/partnerHub.controller.js
//
// Getting into the partner program: the public form, the team's answer, partners added by hand,
// and the first login. Money, challenges and reports live in partners.controller.js.
import asyncHandler from 'express-async-handler';
import Coupon from '../models/Coupon.js';
import Order from '../models/Order.js';
import PartnerApplication from '../models/PartnerApplication.js';
import PartnerNotification from '../models/PartnerNotification.js';
import User from '../models/User.js';
import ApiError from '../utils/apiError.js';
import sendResponse from '../utils/apiResponse.js';
import { recordAdminActivity } from '../utils/adminActivity.js';
import { ensureReferralCoupon, referralCodeBase } from '../utils/loyalty.js';
import { notifyPartner } from '../utils/notifyPartner.js';
import {
  findAccountByEmail,
  openPartnerAccount,
  partnerLoginUrl,
  sendPartnerAccess,
  setPartnerCode,
} from '../utils/partnerAccess.js';
import { baseRateFor, getPartnerSettings, isPartner } from '../utils/partners.js';
import { effectiveTabs } from '../utils/partnerView.js';
import { normalizePhone } from '../utils/phoneNumber.js';
import { savePartnerTerms } from './partners.controller.js';

const DAY = 24 * 60 * 60 * 1000;
const APPLICATION_FIELDS = ['name', 'email', 'emailKey', 'whatsapp', 'governorate', 'instagram', 'facebook', 'bestContent', 'interests', 'area', 'tiktok', 'followers', 'contentType', 'ideas', 'locale'];
const TERMS = ['tier', 'commissionRate', 'discountValue', 'view', 'notes'];

const pick = (body, keys) => Object.fromEntries(keys.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
const isPilot = (settings, userId) =>
  Boolean(userId) && (settings.partnersHub?.pilotPartners ?? []).some((id) => String(id) === String(userId));
const canApply = (settings, userId) => Boolean(settings.partnersHub?.applicationsOpen) || isPilot(settings, userId);
const reapplyDate = (application, settings) =>
  new Date(+new Date(application.reviewedAt) + (settings.partnersHub?.reapplyDays ?? 30) * DAY);
const oauthPlaceholder = (email) => /@oauth\./i.test(String(email || ''));

/** The newest application of an account (by account) or of a person with no account (by email). */
const latestApplication = ({ userId, emailKey }) =>
  PartnerApplication.findOne({ $or: [...(userId ? [{ user: userId }] : []), ...(emailKey ? [{ emailKey }] : [])] })
    .sort({ createdAt: -1 })
    .lean();

// ── Public ──

/** @route GET /api/v1/partners/program — what the programme page and the home band need. */
export const getProgram = asyncHandler(async (req, res) => {
  const s = await getPartnerSettings();
  const tiers = s.partnersHub?.tiersEnabled
    ? s.partnerTiers.map((t) => ({ key: t.key, nameAr: t.nameAr, nameEn: t.nameEn, minMonthlySales: t.minMonthlySales, commissionRate: t.commissionRate }))
    : [{ key: 'basic', nameAr: 'أساسي', nameEn: 'Basic', minMonthlySales: 0, commissionRate: s.partnerCommissionRate }];
  sendResponse(res, {
    message: 'Partner program',
    data: {
      applicationsOpen: canApply(s, req.user?._id),
      tiers,
      discount: { type: s.referralDiscountType, value: s.referralDiscountValue },
      minWithdrawal: s.partnerMinWithdrawal,
      reviewDays: s.partnersHub?.reviewDays ?? 3,
    },
  });
});

/**
 * @route POST /api/v1/partners/apply — with or without a store account.
 * Never says whether an email has a store account: an email that already belongs to a partner gets
 * the same answer, and the owner gets their login email again.
 */
export const applyToProgram = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  if (!canApply(settings, req.user?._id)) throw new ApiError('Applications are closed', 403, { code: 'CLOSED' });

  const data = pick(req.body, APPLICATION_FIELDS);
  let account = null;
  if (req.user) {
    if (req.user.role !== 'user') throw new ApiError('Only customer accounts can apply', 400, { code: 'ADMIN_ACCOUNT' });
    if (isPartner(req.user)) throw new ApiError('This account is already a partner', 409, { code: 'ALREADY_PARTNER' });
    if (req.user.partner?.status === 'suspended') throw new ApiError('This partner account is paused. Contact us.', 403, { code: 'SUSPENDED' });
    account = req.user;
    // The answer goes to the account's own address, not to whatever was typed.
    if (!oauthPlaceholder(account.email)) Object.assign(data, { email: account.email, emailKey: account.email });
  } else {
    account = await findAccountByEmail(data.email, data.emailKey);
    if (isPartner(account)) {
      void sendPartnerAccess(account._id);
      return sendResponse(res, { statusCode: 201, message: 'Application sent', data: { reviewDays: settings.partnersHub?.reviewDays ?? 3 } });
    }
  }

  const last = await latestApplication({ userId: account?._id, emailKey: data.emailKey });
  if (last?.status === 'pending') throw new ApiError('Your application is already being reviewed', 409, { code: 'PENDING' });
  if (last?.status === 'rejected' && reapplyDate(last, settings) > new Date()) {
    throw new ApiError('You can apply again later', 409, { code: 'REAPPLY_LATER', details: { reapplyAt: reapplyDate(last, settings) } });
  }

  let application;
  try {
    application = await PartnerApplication.create({ ...data, user: account?._id ?? null });
  } catch (error) {
    if (error?.code === 11000) throw new ApiError('Your application is already being reviewed', 409, { code: 'PENDING' });
    throw error;
  }
  const reviewDays = settings.partnersHub?.reviewDays ?? 3;
  void notifyPartner('applicationReceived', {
    to: application.email,
    mail: {
      locale: application.locale,
      name: application.name,
      whatsapp: application.whatsapp,
      instagram: application.instagram,
      replyBy: new Date(+application.createdAt + reviewDays * DAY),
    },
  });
  sendResponse(res, { statusCode: 201, message: 'Application sent', data: { reviewDays } });
});

/** @route POST /api/v1/partners/resend { email } — "the email didn't arrive". Same answer for any email. */
export const resendAccess = asyncHandler(async (req, res) => {
  const account = await findAccountByEmail(req.body.email, req.body.emailKey);
  // An account with its own address, or one found through the address written in the application.
  const viaApplication = account
    ? null
    : await PartnerApplication.findOne({ emailKey: req.body.emailKey, status: 'approved' }).sort({ createdAt: -1 }).select('user').lean();
  const user = account ?? (viaApplication?.user ? await User.findById(viaApplication.user).select('partner') : null);
  const last = user?.partner?.portalInvitedAt;
  if (isPartner(user) && (!last || Date.now() - new Date(last).getTime() > 60_000)) void sendPartnerAccess(user._id);
  sendResponse(res, { message: 'If this email belongs to a partner, the email is on its way' });
});

// ── Signed-in account ──

/** @route GET /api/v1/partners/hub — what this account can do: apply, wait, or open the dashboard. */
export const getHubState = asyncHandler(async (req, res) => {
  const partner = isPartner(req.user);
  const [settings, application] = await Promise.all([
    getPartnerSettings(),
    partner ? null : latestApplication({ userId: req.user._id }),
  ]);
  sendResponse(res, {
    message: 'Partners hub',
    data: {
      isPartner: partner,
      suspended: !partner && req.user.partner?.status === 'suspended',
      /** Accepted but has not opened the dashboard yet: the store account shows the good news. */
      isNew: partner && !req.user.partner?.portalActivatedAt,
      mustChangePassword: Boolean(req.user.mustChangePassword),
      applicationsOpen: canApply(settings, req.user._id),
      application: application
        ? {
            status: application.status,
            createdAt: application.createdAt,
            rejectReason: application.rejectReason,
            rejectTip: application.rejectTip,
            reapplyAt: application.status === 'rejected' ? reapplyDate(application, settings) : null,
          }
        : null,
    },
  });
});

/** Dashboard routes: an account on its temporary password has to choose its own first. */
export const requireOwnPassword = (req, res, next) =>
  next(req.user.mustChangePassword ? new ApiError('Choose your own password first', 403, { code: 'MUST_CHANGE_PASSWORD' }) : undefined);

/** @route GET /api/v1/partners/me/shell — name, code and rate around every dashboard page. */
export const getShell = asyncHandler(async (req, res) => {
  const { user } = req;
  const active = isPartner(user);
  if (!active && user.partner?.status !== 'suspended') throw new ApiError('This account is not a partner', 403, { code: 'NOT_PARTNER' });
  const { shellCounts } = await import('../utils/partnerCampaigns.js');
  const reading = getPartnerSettings();
  const [settings, coupon, unread, application, counts] = await Promise.all([
    reading,
    ensureReferralCoupon(user),
    PartnerNotification.countDocuments({ partner: user._id, readAt: null }),
    PartnerApplication.findOne({ user: user._id, status: 'approved' }).sort({ createdAt: -1 }).select('instagram facebook').lean(),
    reading.then((s) => shellCounts(user, s)),
  ]);
  const tier = settings.partnersHub?.tiersEnabled ? settings.partnerTiers.find((t) => t.key === (user.partner?.tier || 'basic')) : null;
  sendResponse(res, {
    message: 'Partner',
    data: {
      name: user.name,
      email: user.email,
      suspended: !active,
      isNew: !user.partner?.portalActivatedAt,
      code: coupon.code,
      discount: { type: coupon.discountType, value: coupon.discountValue },
      rate: baseRateFor(user, settings),
      tier: tier ? { key: tier.key, nameAr: tier.nameAr, nameEn: tier.nameEn } : null,
      view: user.partner?.view || 'full',
      /** Which dashboard tabs this partner sees (home, money and account are always there). */
      tabs: effectiveTabs(user, settings),
      suspension: active ? null : { reason: user.partner?.suspendReason ?? '', at: user.partner?.suspendedAt ?? null },
      minWithdrawal: settings.partnerMinWithdrawal,
      payoutDays: settings.partnerPayoutDays ?? 3,
      social: { instagram: application?.instagram || '', facebook: application?.facebook || '' },
      unread,
      counts,
    },
  });
});

/** @route POST /api/v1/partners/me/welcome — the partner finished the welcome page. */
export const finishWelcome = asyncHandler(async (req, res) => {
  if (!isPartner(req.user)) throw new ApiError('This account is not a partner', 403, { code: 'NOT_PARTNER' });
  await User.updateOne(
    { _id: req.user._id, 'partner.portalActivatedAt': null },
    { $set: { 'partner.portalActivatedAt': new Date() } },
    { timestamps: false }
  );
  sendResponse(res, { message: 'Welcome' });
});

/** @route GET /api/v1/partners/me/notifications */
export const listNotifications = asyncHandler(async (req, res) => {
  const rows = await PartnerNotification.find({ partner: req.user._id }).sort({ createdAt: -1 }).limit(60).lean();
  sendResponse(res, {
    message: 'Notifications',
    data: rows.map(({ _id, type, params, readAt, createdAt }) => ({ _id, type, params, read: Boolean(readAt), createdAt })),
  });
});

/** @route POST /api/v1/partners/me/notifications/read { ids? } — those lines, or all of them. */
export const readNotifications = asyncHandler(async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((id) => /^[a-f0-9]{24}$/i.test(String(id))) : null;
  await PartnerNotification.updateMany(
    { partner: req.user._id, readAt: null, ...(ids ? { _id: { $in: ids } } : {}) },
    { $set: { readAt: new Date() } }
  );
  sendResponse(res, { message: 'Read' });
});

// ── Admin ──

/** NADA10 when free, else NADA10 with a number after it. */
const suggestCode = async (name, settings) => {
  const base = `${referralCodeBase(name)}${settings.referralDiscountType === 'percentage' ? settings.referralDiscountValue : ''}`;
  const taken = new Set((await Coupon.find({ code: { $regex: `^${base}\\d{0,2}$` } }).select('code').lean()).map((c) => c.code));
  for (let i = 1; i < 60; i += 1) {
    const code = i === 1 ? base : `${base}${i}`;
    if (code.length >= 3 && !taken.has(code)) return code;
  }
  return '';
};

/** Store history of some accounts: how many orders and when the last one was. */
const orderFacts = async (ids) => {
  const rows = await Order.aggregate([
    { $match: { user: { $in: ids }, orderStatus: { $ne: 'cancelled' }, pr: null } },
    { $group: { _id: '$user', orders: { $sum: 1 }, lastOrderAt: { $max: '$createdAt' } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), { orders: r.orders, lastOrderAt: r.lastOrderAt }]));
};

const accountView = (user, facts) => ({
  _id: user._id,
  name: user.name,
  email: oauthPlaceholder(user.email) ? '' : user.email,
  phone: user.phone || '',
  code: user.referralCode ?? null,
  isPartner: isPartner(user),
  suspended: !isPartner(user) && user.partner?.status === 'suspended',
  isAdmin: user.role !== 'user',
  orders: facts?.orders ?? 0,
  lastOrderAt: facts?.lastOrderAt ?? null,
});
const ACCOUNT_SELECT = 'name email phone role referralCode partner.isPartner partner.status partner.portalInvitedAt partner.portalActivatedAt';

/** @route GET /api/v1/partners/applications?status=pending|approved|rejected|all */
export const listApplications = asyncHandler(async (req, res) => {
  const status = req.query.status || 'pending';
  const [settings, rows, counts] = await Promise.all([
    getPartnerSettings(),
    PartnerApplication.find(status === 'all' ? {} : { status })
      .sort({ createdAt: status === 'pending' ? 1 : -1 })
      .limit(300)
      .populate('user', ACCOUNT_SELECT)
      .populate('reviewedBy', 'name')
      .lean(),
    PartnerApplication.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);
  // Someone may have opened a store account after applying without one.
  const loose = rows.filter((r) => !r.user);
  if (loose.length) {
    const found = await User.find({ email: { $in: loose.flatMap((r) => [r.email, r.emailKey]) } }).select(ACCOUNT_SELECT).lean();
    for (const row of loose) row.user = found.find((u) => u.email === row.email || u.email === row.emailKey) ?? null;
  }
  const facts = await orderFacts(rows.map((r) => r.user?._id).filter(Boolean));
  const data = [];
  for (const { user, reviewedBy, emailKey, ...row } of rows) {
    data.push({
      ...row,
      reviewedBy: reviewedBy?.name ?? null,
      account: user ? accountView(user, facts.get(String(user._id))) : null,
      suggestedCode: row.status === 'pending' ? user?.referralCode || (await suggestCode(row.name, settings)) : null,
      invitedAt: user?.partner?.portalInvitedAt ?? null,
      openedAt: user?.partner?.portalActivatedAt ?? null,
    });
  }
  sendResponse(res, {
    message: 'Applications',
    data: { rows: data, counts: Object.fromEntries(counts.map((c) => [c._id, c.count])) },
  });
});

/** @route GET /api/v1/partners/applications/count — the number next to the menu item. */
export const countApplications = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Waiting applications', data: { pending: await PartnerApplication.countDocuments({ status: 'pending' }) } });
});

/** Turn an account into a partner with the terms the team chose, then email them the way in. */
const admitPartner = async (req, user, { source, locale }) => {
  if (user.role !== 'user') throw new ApiError('Admin accounts cannot be partners', 400, { code: 'ADMIN_ACCOUNT' });
  if (!user.active) throw new ApiError('This account is deactivated', 400, { code: 'INACTIVE' });
  const terms = pick(req.body, TERMS);
  await savePartnerTerms(user, { ...terms, isPartner: true, ...(locale ? { locale } : {}) }, { source });
  if (req.body.code) await setPartnerCode(user, req.body.code);
  return sendPartnerAccess(user._id, { first: true });
};

/** Refuse an unknown level or a taken code before anything is written. */
const checkTerms = async ({ tier, code }, user) => {
  if (tier && !(await getPartnerSettings()).partnerTiers.some((t) => t.key === tier)) throw new ApiError('Unknown level', 400);
  if (!code) return;
  const owner = await Coupon.findOne({ code: String(code).toUpperCase() }).select('owner').lean();
  if (owner && (!user || String(owner.owner) !== String(user._id))) {
    throw new ApiError('This code is already taken', 409, { code: 'CODE_TAKEN' });
  }
};

/** @route POST /api/v1/partners/applications/:id/approve { tier?, commissionRate?, discountValue?, code?, view? } */
export const approveApplication = asyncHandler(async (req, res) => {
  // Claimed in one step, so two admins cannot both approve it.
  const claimed = await PartnerApplication.findOneAndUpdate(
    { _id: req.params.id, status: 'pending' },
    { $set: { status: 'approved', reviewedBy: req.user._id, reviewedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!claimed) throw new ApiError('This application was already answered', 409, { code: 'ANSWERED' });
  let user;
  let emailed;
  try {
    user = claimed.user ? await User.findById(claimed.user) : await findAccountByEmail(claimed.email, claimed.emailKey);
    if (user && isPartner(user)) throw new ApiError('This account is already a partner', 409, { code: 'ALREADY_PARTNER' });
    await checkTerms(req.body, user);
    user ??= await openPartnerAccount({ name: claimed.name, emailKey: claimed.emailKey, phone: claimed.whatsapp });
    // Saved before the email goes out: the email is sent to the address on the application.
    await PartnerApplication.updateOne({ _id: claimed._id }, { $set: { user: user._id } });
    emailed = await admitPartner(req, user, { source: 'application', locale: claimed.locale });
  } catch (error) {
    await PartnerApplication.updateOne({ _id: claimed._id }, { $set: { status: 'pending', reviewedBy: null, reviewedAt: null } });
    throw error;
  }
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: 'Approved partner application',
  });
  sendResponse(res, { message: 'Application approved', data: { userId: user._id, emailed } });
});

/** @route POST /api/v1/partners/applications/:id/reject { reason, tip? } */
export const rejectApplication = asyncHandler(async (req, res) => {
  const application = await PartnerApplication.findOneAndUpdate(
    { _id: req.params.id, status: 'pending' },
    { $set: { status: 'rejected', rejectReason: req.body.reason, rejectTip: req.body.tip ?? '', reviewedBy: req.user._id, reviewedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!application) throw new ApiError('This application was already answered', 409, { code: 'ANSWERED' });
  const emailed = await notifyPartner('applicationRejected', {
    to: application.email,
    mail: {
      locale: application.locale,
      name: application.name,
      reason: application.rejectReason,
      tip: application.rejectTip,
      reapplyAt: reapplyDate(application, await getPartnerSettings()),
    },
  });
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'partnerApplication',
    resourceId: application._id,
    resourceLabel: application.name,
    summary: 'Rejected partner application',
  });
  sendResponse(res, { message: 'Application rejected', data: { emailed } });
});

/** @route GET /api/v1/partners/lookup?q=  — find the store account behind a mobile or an email. */
export const lookupAccount = asyncHandler(async (req, res) => {
  const { q, qKey } = req.query;
  const phone = q.includes('@') ? '' : normalizePhone(q);
  const user = q.includes('@')
    ? await findAccountByEmail(q, qKey)
    : phone
      ? await User.findOne({ role: 'user', $or: [{ phone }, { phones: phone }] }).sort({ lastActiveAt: -1 })
      : null;
  const facts = user ? await orderFacts([user._id]) : null;
  sendResponse(res, {
    message: 'Account',
    data: { account: user ? accountView(user, facts.get(String(user._id))) : null },
  });
});

/** @route POST /api/v1/partners/users { userId } or { name, email, phone } + terms — add a partner directly. */
export const addPartner = asyncHandler(async (req, res) => {
  const { userId, name, email, emailKey, phone } = req.body;
  let user = userId ? await User.findById(userId) : await findAccountByEmail(email, emailKey);
  if (userId && !user) throw new ApiError('User not found', 404);
  if (user && isPartner(user)) throw new ApiError('This account is already a partner', 409, { code: 'ALREADY_PARTNER' });
  await checkTerms(req.body, user);
  user ??= await openPartnerAccount({ name, emailKey, phone });
  const emailed = await admitPartner(req, user, { source: 'admin' });
  // Their own request, if one was waiting, is answered by this.
  await PartnerApplication.updateMany(
    { status: 'pending', $or: [{ user: user._id }, { emailKey: user.email }] },
    { $set: { status: 'approved', user: user._id, reviewedBy: req.user._id, reviewedAt: new Date() } }
  );
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'create',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: 'Added a partner',
  });
  sendResponse(res, { statusCode: 201, message: 'Partner added', data: { userId: user._id, emailed, loginUrl: partnerLoginUrl() } });
});

/** @route POST /api/v1/partners/users/:id/invite { send } — the dashboard link; emails it when `send`. */
export const invitePartner = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select('partner');
  if (!isPartner(user)) throw new ApiError('This account is not a partner', 404);
  const sent = req.body.send ? await sendPartnerAccess(user._id) : false;
  if (req.body.send && !sent) throw new ApiError('The email could not be sent', 502, { code: 'EMAIL_FAILED' });
  sendResponse(res, { message: 'Invite', data: { url: partnerLoginUrl(), sent } });
});

/** @route POST /api/v1/partners/invites — email every partner who has not opened the dashboard yet. */
export const inviteAllPartners = asyncHandler(async (req, res) => {
  const users = await User.find({ 'partner.isPartner': true, 'partner.portalActivatedAt': null }).select('_id').lean();
  void (async () => {
    for (const { _id } of users) await sendPartnerAccess(_id);
  })().catch(() => {});
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'settings',
    resourceId: req.user._id,
    resourceLabel: 'Partner invites',
    summary: `Sent the dashboard link to ${users.length} partners`,
  });
  sendResponse(res, { message: 'Sending', data: { count: users.length } });
});
