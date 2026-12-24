// src/controllers/loyalty.controller.js
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Coupon from '../models/Coupon.js';
import LoyaltySettings from '../models/LoyaltySettings.js';
import Order from '../models/Order.js';
import PointsTransaction from '../models/PointsTransaction.js';
import Reward from '../models/Reward.js';
import User from '../models/User.js';
import ApiError from '../utils/apiError.js';
import sendResponse from '../utils/apiResponse.js';
import { recordAdminActivity } from '../utils/adminActivity.js';
import { applyPartnerDiscount } from '../services/partners/program.js';
import { markCart } from '../services/partners/attribution.js';
import { recordVisit } from '../services/partners/sources.js';
import {
  ensureReferralCoupon,
  getPointsSummary,
  grantPoints,
  inviteLink,
  reconcilePendingPoints,
  redeemReward,
  syncReferralCouponTerms,
} from '../utils/loyalty.js';

const roundMoney = (value) => Math.round((Number(value) || 0) * 100) / 100;
const oid = (id) => new mongoose.Types.ObjectId(String(id));

const SETTINGS_FIELDS = [
  'enabled',
  'referralDiscountType',
  'referralDiscountValue',
  'referralMinOrder',
  'firstOrderPoints',
  'repeatCustomerPoints',
  'selfUsePoints',
  'ownPurchasePoints',
  'signupBonusPoints',
];
const REWARD_FIELDS = [
  'nameEn',
  'nameAr',
  'descriptionEn',
  'descriptionAr',
  'type',
  'value',
  'product',
  'pointsCost',
  'minOrderAmount',
  'validityDays',
  'isActive',
  'sortOrder',
  'audience',
];
const pick = (body, keys) =>
  Object.fromEntries(keys.filter((key) => body?.[key] !== undefined).map((key) => [key, body[key]]));

const publicSettings = (settings) => ({
  enabled: settings.enabled,
  referralDiscountType: settings.referralDiscountType,
  referralDiscountValue: settings.referralDiscountValue,
  referralMinOrder: settings.referralMinOrder,
  firstOrderPoints: settings.firstOrderPoints,
  repeatCustomerPoints: settings.repeatCustomerPoints,
  selfUsePoints: settings.selfUsePoints,
  ownPurchasePoints: settings.ownPurchasePoints,
  signupBonusPoints: settings.signupBonusPoints,
});

/** How much a referral coupon has generated (orders that count: not cancelled/refunded). */
const referralCouponStats = async (couponId) => {
  if (!couponId) return null;
  const [agg] = await Order.aggregate([
    {
      $match: {
        couponId: oid(couponId),
        orderStatus: { $ne: 'cancelled' },
        paymentStatus: { $ne: 'refunded' },
      },
    },
    {
      $group: {
        _id: null,
        orders: { $sum: 1 },
        buyers: { $addToSet: '$user' },
        grossSales: { $sum: '$subtotal' },
        netSales: { $sum: '$totalPrice' },
        discountGiven: { $sum: { $ifNull: ['$couponDiscountAmount', '$discountAmount'] } },
      },
    },
  ]);
  const [points] = await PointsTransaction.aggregate([
    {
      $match: {
        coupon: oid(couponId),
        kind: { $in: ['referral_first', 'referral_repeat', 'referral_self'] },
        status: { $in: ['pending', 'confirmed'] },
      },
    },
    { $group: { _id: '$status', points: { $sum: '$points' } } },
  ]).then((rows) => [
    {
      confirmed: rows.find((row) => row._id === 'confirmed')?.points ?? 0,
      pending: rows.find((row) => row._id === 'pending')?.points ?? 0,
    },
  ]);
  return {
    orders: agg?.orders ?? 0,
    uniqueBuyers: agg?.buyers?.filter(Boolean).length ?? 0,
    grossSales: roundMoney(agg?.grossSales),
    netSales: roundMoney(agg?.netSales),
    discountGiven: roundMoney(agg?.discountGiven),
    pointsConfirmed: points.confirmed,
    pointsPending: points.pending,
  };
};

const activeRewardCoupons = (userId) =>
  Coupon.find({
    source: 'reward',
    assignedTo: userId,
    isActive: true,
    $expr: { $lt: ['$usageCount', { $ifNull: ['$maxUsage', 1] }] },
    $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
  })
    .populate('reward', 'nameEn nameAr type value')
    .populate('freeProduct', 'name nameEn nameAr slug images price')
    .sort({ createdAt: -1 })
    .lean();

// ── Customer ──

/** @route GET /api/v1/loyalty/me/summary — header strip (balance, pending, code). */
export const getMySummary = asyncHandler(async (req, res) => {
  const summary = await getPointsSummary(req.user._id);
  sendResponse(res, { message: 'Points summary', data: summary });
});

/** @route GET /api/v1/loyalty/me — full rewards page payload. */
export const getMyLoyalty = asyncHandler(async (req, res) => {
  const userId = req.user._id;
  const coupon = await ensureReferralCoupon(userId);
  const me = await User.findById(userId).select('partner.isPartner').lean();
  const isPartner = Boolean(me?.partner?.isPartner);
  const [summary, settings, rewards, myRewards, history, stats] = await Promise.all([
    getPointsSummary(userId),
    LoyaltySettings.getSingleton(),
    Reward.find({ isActive: true, ...(isPartner ? {} : { audience: { $ne: 'partners' } }) })
      .populate('product', 'name nameEn nameAr slug images price priceAfterDiscount stock isActive')
      .sort({ sortOrder: 1, pointsCost: 1 })
      .lean(),
    activeRewardCoupons(userId),
    PointsTransaction.find({ user: userId })
      .sort({ createdAt: -1 })
      .limit(50)
      .populate('reward', 'nameEn nameAr')
      .lean(),
    referralCouponStats(coupon?._id),
  ]);

  sendResponse(res, {
    message: 'Loyalty data',
    data: {
      ...summary,
      isPartner,
      referral: coupon
        ? {
            code: coupon.code,
            link: inviteLink(coupon.code),
            discountType: coupon.discountType,
            discountValue: coupon.discountValue,
            minOrderAmount: coupon.minOrderAmount ?? 0,
            stats,
          }
        : null,
      rules: publicSettings(settings),
      rewards,
      myRewards,
      history,
    },
  });
});

/** @route POST /api/v1/loyalty/rewards/:id/redeem */
export const redeemMyReward = asyncHandler(async (req, res) => {
  const { coupon, reward, balance } = await redeemReward(req.user._id, req.params.id);
  sendResponse(res, {
    statusCode: 201,
    message: 'Reward claimed',
    data: {
      balance,
      coupon: { _id: coupon._id, code: coupon.code, expiresAt: coupon.expiresAt, discountType: coupon.discountType },
      reward: { _id: reward._id, type: reward.type, nameEn: reward.nameEn, nameAr: reward.nameAr },
    },
  });
});

/** @route PATCH /api/v1/loyalty/me/onboarding — the guided tour was finished/skipped. */
export const markTourSeen = asyncHandler(async (req, res) => {
  const reset = req.body?.reset === true;
  await User.updateOne(
    { _id: req.user._id },
    { $set: { 'onboarding.rewardsTourSeenAt': reset ? null : new Date() } }
  );
  sendResponse(res, { message: 'Onboarding updated', data: { reset } });
});

/** @route GET /api/v1/loyalty/invite/:code — public, for the "X gave you N% off" banner. */
/**
 * @route GET /api/v1/loyalty/perks — public: what a new customer gets for signing up
 * (welcome points + the discount an invite code gives), shown before they register.
 */
export const getSignupPerks = asyncHandler(async (req, res) => {
  const settings = await LoyaltySettings.getSingleton();
  sendResponse(res, {
    message: 'Signup perks',
    data: {
      enabled: Boolean(settings.enabled),
      signupBonusPoints: settings.enabled ? settings.signupBonusPoints ?? 0 : 0,
      referralDiscountType: settings.referralDiscountType,
      referralDiscountValue: settings.enabled ? settings.referralDiscountValue ?? 0 : 0,
    },
  });
});

export const getInvite = asyncHandler(async (req, res, next) => {
  const coupon = await Coupon.findOne({
    code: String(req.params.code || '').toUpperCase().trim(),
    source: 'referral',
    isActive: true,
  })
    .populate('owner', 'name')
    .lean();
  if (!coupon) return next(new ApiError('Invite code not found', 404));
  sendResponse(res, {
    message: 'Invite',
    data: {
      code: coupon.code,
      inviterFirstName: String(coupon.owner?.name || '').trim().split(/\s+/)[0] || null,
      discountType: coupon.discountType,
      discountValue: coupon.discountValue,
      minOrderAmount: coupon.minOrderAmount ?? 0,
    },
  });
});

/** @route POST /api/v1/loyalty/invite/:code/visit — someone opened a partner's link. Counted, never identified. */
export const countInviteVisit = asyncHandler(async (req, res) => {
  await recordVisit(req.params.code, req.body?.via, req.body?.visitor);
  sendResponse(res, { message: 'Counted' });
});

/** @route POST /api/v1/loyalty/invite/cart { visitor } — someone a partner's link brought put a product in the bag. */
export const countInviteCart = asyncHandler(async (req, res) => {
  await markCart(req.body?.visitor);
  sendResponse(res, { message: 'Counted' });
});

// ── Admin ──

/** @route GET /api/v1/loyalty/settings */
export const getSettings = asyncHandler(async (req, res) => {
  const settings = await LoyaltySettings.getSingleton();
  sendResponse(res, { message: 'Loyalty settings', data: publicSettings(settings) });
});

/** @route PUT /api/v1/loyalty/settings — also re-syncs every referral coupon's discount. */
export const updateSettings = asyncHandler(async (req, res) => {
  const settings = await LoyaltySettings.getSingleton();
  const before = publicSettings(settings);
  settings.set({ ...pick(req.body, SETTINGS_FIELDS), updatedBy: req.user._id });
  await settings.save();

  const termsChanged = ['referralDiscountType', 'referralDiscountValue', 'referralMinOrder'].some(
    (key) => before[key] !== settings[key]
  );
  if (termsChanged) await syncReferralCouponTerms(settings);

  recordAdminActivity(req, {
    tab: 'loyalty',
    action: 'update',
    resourceType: 'settings',
    resourceId: settings._id,
    resourceLabel: 'Loyalty settings',
    summary: 'Updated loyalty & points settings',
  });
  sendResponse(res, { message: 'Loyalty settings saved', data: publicSettings(settings) });
});

/** @route GET /api/v1/loyalty/rewards (admin: all, incl. inactive) */
export const listRewards = asyncHandler(async (req, res) => {
  const rewards = await Reward.find()
    .populate('product', 'name nameEn nameAr slug images price')
    .sort({ sortOrder: 1, pointsCost: 1 })
    .lean();
  const redeemed = await PointsTransaction.aggregate([
    { $match: { kind: 'redeem', reward: { $ne: null } } },
    { $group: { _id: '$reward', count: { $sum: 1 } } },
  ]);
  const counts = new Map(redeemed.map((row) => [String(row._id), row.count]));
  sendResponse(res, {
    message: 'Rewards',
    data: rewards.map((reward) => ({ ...reward, redeemedCount: counts.get(String(reward._id)) ?? 0 })),
  });
});

/** @route POST /api/v1/loyalty/rewards */
export const createReward = asyncHandler(async (req, res) => {
  const reward = await Reward.create({ ...pick(req.body, REWARD_FIELDS), createdBy: req.user._id });
  recordAdminActivity(req, {
    tab: 'loyalty',
    action: 'create',
    resourceType: 'reward',
    resourceId: reward._id,
    resourceLabel: reward.nameEn,
    summary: `Created reward "${reward.nameEn}"`,
  });
  sendResponse(res, { statusCode: 201, message: 'Reward created', data: reward });
});

/** @route PUT /api/v1/loyalty/rewards/:id */
export const updateReward = asyncHandler(async (req, res, next) => {
  const reward = await Reward.findById(req.params.id);
  if (!reward) return next(new ApiError('Reward not found', 404));
  reward.set(pick(req.body, REWARD_FIELDS));
  await reward.save();
  recordAdminActivity(req, {
    tab: 'loyalty',
    action: 'update',
    resourceType: 'reward',
    resourceId: reward._id,
    resourceLabel: reward.nameEn,
    summary: `Updated reward "${reward.nameEn}"`,
  });
  sendResponse(res, { message: 'Reward updated', data: reward });
});

/** @route DELETE /api/v1/loyalty/rewards/:id — coupons already claimed stay valid. */
export const deleteReward = asyncHandler(async (req, res, next) => {
  const reward = await Reward.findByIdAndDelete(req.params.id);
  if (!reward) return next(new ApiError('Reward not found', 404));
  recordAdminActivity(req, {
    tab: 'loyalty',
    action: 'delete',
    resourceType: 'reward',
    resourceId: reward._id,
    resourceLabel: reward.nameEn,
    summary: `Deleted reward "${reward.nameEn}"`,
  });
  sendResponse(res, { message: 'Reward deleted', data: null });
});

/** @route GET /api/v1/loyalty/users/:id — customer drawer: points, invite coupon, coupons used. */
export const getUserLoyalty = asyncHandler(async (req, res, next) => {
  const user = await User.findById(req.params.id).select('name referralCode referralCoupon referredBy codeDiscount partner.isPartner partner.status');
  const settings = await LoyaltySettings.getSingleton();
  if (!user) return next(new ApiError('User not found', 404));
  await reconcilePendingPoints({ userId: user._id });

  const coupon = await ensureReferralCoupon(user);
  const [summary, history, stats, couponsUsed, referredBy] = await Promise.all([
    getPointsSummary(user._id),
    PointsTransaction.find({ user: user._id })
      .sort({ createdAt: -1 })
      .limit(20)
      .populate('reward', 'nameEn nameAr')
      .populate('createdBy', 'name')
      .lean(),
    referralCouponStats(coupon?._id),
    Order.find({ user: user._id, couponCode: { $ne: null } })
      .select('couponCode couponSource couponDiscountAmount discountAmount totalPrice orderStatus createdAt')
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
    user.referredBy ? User.findById(user.referredBy).select('name').lean() : null,
  ]);

  sendResponse(res, {
    message: 'Customer loyalty',
    data: {
      ...summary,
      referral: coupon
        ? {
            couponId: coupon._id,
            code: coupon.code,
            link: inviteLink(coupon.code),
            discountType: coupon.discountType,
            discountValue: coupon.discountValue,
            usageCount: coupon.usageCount ?? 0,
            stats,
            /** Their own discount (null = the shared one). A partner's is set on the partner page instead. */
            ownDiscount: user.partner?.isPartner ? null : user.codeDiscount ?? null,
            sharedDiscount: { type: settings.referralDiscountType, value: settings.referralDiscountValue },
            managedByPartner: Boolean(user.partner?.isPartner || user.partner?.status === 'suspended'),
          }
        : null,
      referredBy: referredBy ? { _id: referredBy._id, name: referredBy.name } : null,
      history,
      couponsUsed: couponsUsed.map((order) => ({
        orderId: order._id,
        code: order.couponCode,
        source: order.couponSource ?? null,
        discount: roundMoney(order.couponDiscountAmount ?? order.discountAmount),
        total: order.totalPrice,
        status: order.orderStatus,
        createdAt: order.createdAt,
      })),
    },
  });
});

/** @route PUT /api/v1/loyalty/users/:id/code-discount { value: 1-100 | null } — someone who is not a partner. */
export const setCodeDiscount = asyncHandler(async (req, res, next) => {
  const user = await User.findById(req.params.id).select('name email role referralCode referralCoupon codeDiscount partner');
  if (!user) return next(new ApiError('User not found', 404));
  if (user.role !== 'user') return next(new ApiError('Only customer accounts have an invite code', 400));
  if (user.partner?.isPartner || user.partner?.status === 'suspended') return next(new ApiError('Change a partner\'s code from the partner page', 409, { code: 'IS_PARTNER' }));
  const before = user.codeDiscount ?? null;
  const value = req.body.value ?? null;
  const coupon = await ensureReferralCoupon(user);
  await User.updateOne({ _id: user._id }, { $set: { codeDiscount: value } });
  await applyPartnerDiscount({ _id: user._id, codeDiscount: value, referralCoupon: coupon._id }, await LoyaltySettings.getSingleton());
  recordAdminActivity(req, {
    tab: 'customers',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: value === null ? `Code ${coupon.code} is back to the shared discount` : `Code ${coupon.code} now gives ${value}% off (was ${before === null ? 'the shared discount' : `${before}%`})`,
  });
  sendResponse(res, { message: 'Code discount saved', data: { value } });
});

/** @route POST /api/v1/loyalty/users/:id/adjust — manual ± points with a reason. */
export const adjustUserPoints = asyncHandler(async (req, res, next) => {
  const points = Math.trunc(Number(req.body?.points));
  const note = String(req.body?.note ?? '').trim();
  if (!Number.isFinite(points) || points === 0) return next(new ApiError('Enter a non-zero number of points', 400));
  if (!note) return next(new ApiError('A reason is required', 400));
  const user = await User.findById(req.params.id).select('name email pointsBalance');
  if (!user) return next(new ApiError('User not found', 404));

  const row = await grantPoints({
    userId: user._id,
    points,
    kind: 'admin_adjust',
    note,
    createdBy: req.user._id,
  });
  recordAdminActivity(req, {
    tab: 'loyalty',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: `${points > 0 ? 'Added' : 'Removed'} ${Math.abs(row?.points ?? 0)} points (${note})`,
  });
  const summary = await getPointsSummary(user._id);
  sendResponse(res, { message: 'Points adjusted', data: { applied: row?.points ?? 0, ...summary } });
});
