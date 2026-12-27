// src/controllers/partners/applications.controller.js
//
// Getting into the partner program: the application, the team's answer, partners added by hand,
// and the onboarding. Everyone here already has a store account.
import asyncHandler from 'express-async-handler';
import Coupon from '../../models/Coupon.js';
import Order from '../../models/Order.js';
import { TERMS_VERSION } from '../../constants/partnerTerms.js';
import PartnerApplication from '../../models/PartnerApplication.js';
import PartnerNotification from '../../models/PartnerNotification.js';
import SiteSettings from '../../models/SiteSettings.js';
import User from '../../models/User.js';
import { topicsFor } from '../../constants/howTopics.js';
import { toursUpdate } from '../../constants/partnerTours.js';
import { findAccountByEmail, isPlaceholderEmail, onboardingUrl, sendPartnerAccess, setPartnerCode } from '../../services/partners/access.js';
import { howTopics } from '../../services/partners/knowledge/library.js';
import { unreadMessagesOf } from '../../services/partners/messages.js';
import { emailProblem } from '../../utils/emailAddress.js';
import { mailboxOwner } from '../../services/partners/addresses.js';
import { notifyPartner } from '../../services/partners/notify.js';
import { shownRate } from '../../services/partners/caps.js';
import { bannersView } from '../../services/partners/banners.js';
import { missingAccounts } from '../../services/partners/accounts.js';
import { LIVE_ORDER, baseRateFor, getPartnerSettings, isPartner, programDiscount } from '../../services/partners/program.js';
import { DAY, escapeRegex, pick } from '../../services/partners/shared.js';
import { savePartnerTerms } from '../../services/partners/terms.js';
import { effectiveTabs } from '../../services/partners/view.js';
import { recordAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';
import { ensureReferralCoupon, referralCodeBase } from '../../utils/loyalty.js';
import { normalizePhone } from '../../utils/phoneNumber.js';
import { RETURN_WINDOW_DAYS } from '../../utils/returnWindow.js';

const APPLICATION_FIELDS = ['name', 'email', 'emailKey', 'whatsapp', 'governorate', 'instagram', 'facebook', 'bestContent', 'interests', 'area', 'tiktok', 'followers', 'contentType', 'ideas', 'locale'];
/** What the applicant can see and change while the team has not answered yet. */
const EDITABLE_FIELDS = ['name', 'whatsapp', 'governorate', 'instagram', 'facebook', 'bestContent', 'interests', 'area', 'tiktok', 'followers', 'contentType', 'ideas', 'locale'];
const TERMS = ['tier', 'rateMode', 'rateBonus', 'commissionRate', 'discountValue', 'view', 'notes'];

const isPilot = (settings, userId) =>
  Boolean(userId) && (settings.partnersHub?.pilotPartners ?? []).some((id) => String(id) === String(userId));
const canApply = (settings, userId) => Boolean(settings.partnersHub?.applicationsOpen) || isPilot(settings, userId);
const reapplyDate = (application, settings) =>
  new Date(+new Date(application.reviewedAt) + (settings.partnersHub?.reapplyDays ?? 30) * DAY);
/** Partners sign in with a store account, so there has to be one before they are accepted. */
const noAccount = () => new ApiError('This person has no store account yet', 409, { code: 'NO_ACCOUNT' });

/** The newest application of an account (by account) or of a person with no account (by email). */
const latestApplication = ({ userId, emailKey }) =>
  PartnerApplication.findOne({ $or: [...(userId ? [{ user: userId }] : []), ...(emailKey ? [{ emailKey }] : [])] })
    .sort({ createdAt: -1 })
    .lean();

// ── Public ──

/** @route GET /api/v1/partners/program — what the programme page and the home band need. */
export const getProgram = asyncHandler(async (req, res) => {
  const [s, site] = await Promise.all([getPartnerSettings(), SiteSettings.findOne({ singletonKey: 'main' }).select('partnerBanners').lean()]);
  const tiers = s.partnersHub?.tiersEnabled
    ? s.partnerTiers.map((t) => ({ key: t.key, nameAr: t.nameAr, nameEn: t.nameEn, minMonthlySales: t.minMonthlySales, commissionRate: shownRate(s, t.commissionRate) }))
    : [{ key: 'basic', nameAr: 'أساسي', nameEn: 'Basic', minMonthlySales: 0, commissionRate: shownRate(s, s.partnerCommissionRate) }];
  sendResponse(res, {
    message: 'Partner program',
    data: {
      applicationsOpen: canApply(s, req.user?._id),
      tiers,
      discount: programDiscount(s),
      minWithdrawal: s.partnerMinWithdrawal,
      payoutDays: s.partnerPayoutDays ?? 3,
      returnDays: RETURN_WINDOW_DAYS,
      reviewDays: s.partnersHub?.reviewDays ?? 3,
      reapplyDays: s.partnersHub?.reapplyDays ?? 30,
      banners: bannersView(site?.partnerBanners),
    },
  });
});

/** @route POST /api/v1/partners/apply */
export const applyToProgram = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const { user: account } = req;
  if (!canApply(settings, account._id)) throw new ApiError('Applications are closed', 403, { code: 'CLOSED' });
  if (account.role !== 'user') throw new ApiError('Only customer accounts can apply', 400, { code: 'ADMIN_ACCOUNT' });
  if (isPartner(account)) throw new ApiError('This account is already a partner', 409, { code: 'ALREADY_PARTNER' });
  if (account.partner?.status === 'suspended') throw new ApiError('This partner account is paused. Contact us.', 403, { code: 'SUSPENDED' });

  const data = pick(req.body, APPLICATION_FIELDS);
  // The answer goes to the account's own address, not to whatever was typed, unless that address cannot receive mail.
  if (!emailProblem(account.email)) Object.assign(data, { email: account.email, emailKey: account.email });
  else if (await mailboxOwner(data.email, account._id)) throw new ApiError('Another account already uses this email', 409, { code: 'EMAIL_TAKEN' });

  const last = await latestApplication({ userId: account._id, emailKey: data.emailKey });
  if (last?.status === 'pending') throw new ApiError('Your application is already being reviewed', 409, { code: 'PENDING' });
  if (last?.status === 'rejected' && reapplyDate(last, settings) > new Date()) {
    throw new ApiError('You can apply again later', 409, { code: 'REAPPLY_LATER', details: { reapplyAt: reapplyDate(last, settings) } });
  }

  let application;
  try {
    application = await PartnerApplication.create({ ...data, user: account._id, terms: { version: TERMS_VERSION, acceptedAt: new Date() } });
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

/** @route PATCH /api/v1/partners/apply — change the answers while the application is still waiting. */
export const updateApplication = asyncHandler(async (req, res) => {
  const application = await PartnerApplication.findOneAndUpdate(
    { user: req.user._id, status: 'pending' },
    { $set: pick(req.body, EDITABLE_FIELDS) },
    { new: true, runValidators: true, sort: { createdAt: -1 } },
  ).lean();
  if (!application) throw new ApiError('There is no application waiting to change', 409, { code: 'NOT_PENDING' });
  sendResponse(res, { message: 'Application updated', data: { updatedAt: application.updatedAt } });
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
      applicationsOpen: canApply(settings, req.user._id),
      application: application
        ? {
            status: application.status,
            createdAt: application.createdAt,
            rejectReason: application.rejectReason,
            rejectTip: application.rejectTip,
            reapplyAt: application.status === 'rejected' ? reapplyDate(application, settings) : null,
            // The applicant's own answers, shown back to them and used to edit a waiting application.
            answers: pick(application, ['email', ...EDITABLE_FIELDS.filter((f) => f !== 'locale')]),
          }
        : null,
    },
  });
});

/** @route GET /api/v1/partners/me/shell — name, code and rate around every dashboard page. */
export const getShell = asyncHandler(async (req, res) => {
  const { user } = req;
  const active = isPartner(user);
  if (!active && user.partner?.status !== 'suspended') throw new ApiError('This account is not a partner', 403, { code: 'NOT_PARTNER' });
  const { shellCounts } = await import('../../services/partners/campaigns/index.js');
  const reading = getPartnerSettings();
  const [settings, coupon, unread, application, counts, messages, topics] = await Promise.all([
    reading,
    ensureReferralCoupon(user),
    PartnerNotification.countDocuments({ partner: user._id, readAt: null }),
    PartnerApplication.findOne({ user: user._id, status: 'approved' }).sort({ createdAt: -1 }).select('instagram facebook tiktok').lean(),
    reading.then((s) => shellCounts(user, s)),
    unreadMessagesOf(user._id),
    active ? howTopics().catch(() => []) : [],
  ]);
  const tier = settings.partnersHub?.tiersEnabled ? settings.partnerTiers.find((t) => t.key === (user.partner?.tier || 'basic')) : null;
  const tabs = effectiveTabs(user, settings);
  sendResponse(res, {
    message: 'Partner',
    data: {
      name: user.name,
      email: user.email,
      suspended: !active,
      isNew: !user.partner?.portalActivatedAt,
      tours: user.partner?.toursSeen ?? [],
      code: coupon.code,
      discount: { type: coupon.discountType, value: coupon.discountValue },
      rate: baseRateFor(user, settings),
      tier: tier ? { key: tier.key, nameAr: tier.nameAr, nameEn: tier.nameEn } : null,
      view: user.partner?.view || 'full',
      /** Which dashboard tabs this partner sees (home, money and account are always there). */
      tabs,
      /** The «how it works» guides they can open: a «؟» shows only where there is one. */
      how: topicsFor(topics, tabs, counts),
      suspension: active ? null : { reason: user.partner?.suspendReason ?? '', at: user.partner?.suspendedAt ?? null },
      minWithdrawal: settings.partnerMinWithdrawal,
      payoutDays: settings.partnerPayoutDays ?? 3,
      /** Their accounts, from the application until they save them. `missing`: what still stops them applying and sending. */
      social: {
        instagram: user.partner?.instagram || application?.instagram || '',
        facebook: user.partner?.facebook || application?.facebook || '',
        tiktok: user.partner?.tiktok || application?.tiktok || '',
        missing: missingAccounts(user),
      },
      /** They have somewhere to receive their money. */
      hasPayout: Boolean(user.partner?.payoutMethods?.length),
      unread,
      ...messages,
      counts,
    },
  });
});

/** @route POST /api/v1/partners/me/welcome — the onboarding was finished or skipped; it never shows again. */
export const finishWelcome = asyncHandler(async (req, res) => {
  if (!isPartner(req.user)) throw new ApiError('This account is not a partner', 403, { code: 'NOT_PARTNER' });
  await User.updateOne(
    { _id: req.user._id, 'partner.portalActivatedAt': null },
    { $set: { 'partner.portalActivatedAt': new Date() } },
    { timestamps: false }
  );
  sendResponse(res, { message: 'Welcome' });
});

/** @route POST /api/v1/partners/me/tours — { tours: [ids] } were shown or skipped, or { reset: true } to see the main one again. */
export const saveTours = asyncHandler(async (req, res) => {
  if (!isPartner(req.user)) throw new ApiError('This account is not a partner', 403, { code: 'NOT_PARTNER' });
  await User.updateOne({ _id: req.user._id }, toursUpdate(req.body), { timestamps: false });
  sendResponse(res, { message: 'Saved' });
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
  email: isPlaceholderEmail(user.email) ? '' : user.email,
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
  for (const { user, reviewedBy, emailKey: _emailKey, ...row } of rows) {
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
const admitPartner = async (req, user, { source, locale, sendEmail = true, body = req.body }) => {
  if (user.role !== 'user') throw new ApiError('Admin accounts cannot be partners', 400, { code: 'ADMIN_ACCOUNT' });
  if (!user.active) throw new ApiError('This account is deactivated', 400, { code: 'INACTIVE' });
  const terms = pick(body, TERMS);
  await savePartnerTerms(user, { ...terms, isPartner: true, ...(locale ? { locale } : {}) }, { source });
  if (body.code) await setPartnerCode(user, body.code);
  // Without the email they still find it in their account.
  if (!sendEmail) {
    const coupon = await ensureReferralCoupon(user);
    await notifyPartner('accepted', { userId: user._id, params: { code: coupon.code }, bellOnly: true });
    return false;
  }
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
    if (!user) throw noAccount();
    await checkTerms(req.body, user);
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

/**
 * The one way a partner is added by hand: terms, code, email, their waiting application answered.
 * Shared by adding one account and adding many. Returns whether the email was sent.
 */
const addPartnerAccount = async (req, user, { sendEmail = true, body } = {}) => {
  const emailed = await admitPartner(req, user, { source: 'admin', sendEmail, body });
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
  return emailed;
};

/** @route POST /api/v1/partners/users { userId } + terms — add a partner directly. */
export const addPartner = asyncHandler(async (req, res) => {
  const user = await User.findById(req.body.userId);
  if (!user) throw noAccount();
  if (isPartner(user)) throw new ApiError('This account is already a partner', 409, { code: 'ALREADY_PARTNER' });
  await checkTerms(req.body, user);
  const emailed = await addPartnerAccount(req, user);
  sendResponse(res, { statusCode: 201, message: 'Partner added', data: { userId: user._id, emailed, url: onboardingUrl() } });
});

/** Why an account cannot be added, or null when it can. */
export const skipReason = (user) => {
  if (!user) return 'NOT_FOUND';
  if (isPartner(user)) return 'ALREADY_PARTNER';
  // A stopped partner comes back from their own page (with its history), not as a new partner.
  if (user.partner?.status === 'suspended') return 'SUSPENDED';
  if (user.role !== 'user') return 'ADMIN_ACCOUNT';
  if (user.active === false) return 'INACTIVE';
  return null;
};

/** @route POST /api/v1/partners/add-many { userIds, sendEmail?, ...terms } — several accounts, the same terms. */
export const addManyPartners = asyncHandler(async (req, res) => {
  const ids = [...new Set(req.body.userIds.map(String))];
  // The terms are checked once (an unknown level fails everything). A custom code makes no sense for many people.
  await checkTerms({ tier: req.body.tier }, null);
  const users = await User.find({ _id: { $in: ids } });
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const added = [];
  const skipped = [];
  for (const id of ids) {
    const user = byId.get(id);
    const reason = skipReason(user);
    if (reason) {
      skipped.push({ userId: id, name: user?.name ?? '', reason });
      continue;
    }
    // No code is passed: each partner gets their own generated code.
    await addPartnerAccount(req, user, { sendEmail: req.body.sendEmail !== false, body: { ...req.body, code: undefined } });
    added.push({ userId: user._id, name: user.name, code: (await ensureReferralCoupon(user))?.code ?? '' });
  }
  sendResponse(res, { statusCode: 201, message: 'Partners added', data: { added, skipped, url: onboardingUrl() } });
});

/** @route GET /api/v1/partners/candidates?q&filter=all|buyers|applied&page&limit — store accounts that could become partners. */
export const listCandidates = asyncHandler(async (req, res) => {
  const filter = ['all', 'buyers', 'applied'].includes(req.query.filter) ? req.query.filter : 'all';
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.max(5, Math.min(100, Number.parseInt(req.query.limit, 10) || 20));
  const q = String(req.query.q || '').trim();

  const match = { role: 'user', active: { $ne: false } };
  if (q) {
    const phone = q.includes('@') ? '' : normalizePhone(q);
    const rx = { $regex: escapeRegex(q), $options: 'i' };
    match.$or = [{ name: rx }, { email: rx }, { phone: rx }, ...(phone ? [{ phone }, { phones: phone }] : [])];
  }
  const matchApplied = async () => {
    const [users, keys] = await Promise.all([PartnerApplication.distinct('user', { user: { $ne: null } }), PartnerApplication.distinct('emailKey', {})]);
    return { $and: [match, { 'partner.isPartner': { $ne: true } }, { $or: [{ _id: { $in: users } }, { email: { $in: keys.filter(Boolean) } }] }] };
  };

  const fields = { name: 1, email: 1, phone: 1, avatar: 1, role: 1, 'partner.isPartner': 1, 'partner.status': 1 };
  let users;
  let total;
  const stats = new Map();
  if (filter === 'buyers') {
    // Most orders first: ranked in one aggregate over the orders, then the page's accounts are read.
    const [result] = await Order.aggregate([
      { $match: { ...LIVE_ORDER, pr: null, user: { $ne: null } } },
      { $group: { _id: '$user', orders: { $sum: 1 }, spent: { $sum: '$totalPrice' }, lastOrderAt: { $max: '$createdAt' } } },
      { $lookup: { from: User.collection.name, let: { id: '$_id' }, pipeline: [{ $match: { $and: [match, { $expr: { $eq: ['$_id', '$$id'] } }] } }, { $project: fields }], as: 'u' } },
      { $unwind: '$u' },
      { $sort: { orders: -1, lastOrderAt: -1 } },
      { $facet: { rows: [{ $skip: (page - 1) * limit }, { $limit: limit }], total: [{ $count: 'n' }] } },
    ]);
    users = result.rows.map((r) => r.u);
    total = result.total[0]?.n ?? 0;
    for (const r of result.rows) stats.set(String(r._id), r);
  } else {
    const where = filter === 'applied' ? await matchApplied() : match;
    [users, total] = await Promise.all([
      User.find(where).select('name email phone avatar role partner.isPartner partner.status').sort({ lastActiveAt: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      User.countDocuments(where),
    ]);
    const ids = users.map((u) => u._id);
    if (ids.length) {
      const rows = await Order.aggregate([
        { $match: { ...LIVE_ORDER, pr: null, user: { $in: ids } } },
        { $group: { _id: '$user', orders: { $sum: 1 }, spent: { $sum: '$totalPrice' }, lastOrderAt: { $max: '$createdAt' } } },
      ]);
      for (const r of rows) stats.set(String(r._id), r);
    }
  }

  const ids = users.map((u) => u._id);
  const emails = users.map((u) => u.email).filter(Boolean);
  const applications = ids.length ? await PartnerApplication.find({ $or: [{ user: { $in: ids } }, { emailKey: { $in: emails } }] }).select('user emailKey').lean() : [];
  const appliedUsers = new Set(applications.map((a) => String(a.user)));
  const appliedEmails = new Set(applications.map((a) => a.emailKey));

  sendResponse(res, {
    message: 'Candidates',
    data: {
      rows: users.map((u) => {
        const st = stats.get(String(u._id));
        return {
          _id: u._id,
          name: u.name,
          email: isPlaceholderEmail(u.email) ? '' : u.email,
          phone: u.phone || '',
          avatar: u.avatar ?? null,
          suspended: !isPartner(u) && u.partner?.status === 'suspended',
          orders: st?.orders ?? 0,
          spent: Math.round((st?.spent ?? 0) * 100) / 100,
          lastOrderAt: st?.lastOrderAt ?? null,
          isPartner: isPartner(u),
          applied: appliedUsers.has(String(u._id)) || appliedEmails.has(u.email),
        };
      }),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    },
  });
});

/** @route POST /api/v1/partners/users/:id/invite { send } — the dashboard link; emails it when `send`. */
export const invitePartner = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select('partner');
  if (!isPartner(user)) throw new ApiError('This account is not a partner', 404);
  const sent = req.body.send ? await sendPartnerAccess(user._id) : false;
  if (req.body.send && !sent) throw new ApiError('The email could not be sent', 502, { code: 'EMAIL_FAILED' });
  sendResponse(res, { message: 'Invite', data: { url: onboardingUrl(), sent } });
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
