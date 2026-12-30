// src/utils/loyalty.js
//
// Points & referral program — the single place that decides who earns what and when.
//
//  - Every customer gets a personal referral coupon (code = name + digits).
//  - Orders that use it earn the OWNER points (more for a new customer's first order, less for a
//    repeat customer, a separate amount when the owner uses it themself); every buyer also earns
//    "own purchase" points. All of it starts PENDING and is confirmed when the order is delivered.
//  - Cancelled / refunded / fully returned orders reverse the points (confirmed ones are clawed
//    back, never below 0) and give coupon usage back.
//  - Points are spent on catalog rewards, which mint a personal single-use coupon.
import mongoose from 'mongoose';
import Cart from '../models/Cart.js';
import Coupon from '../models/Coupon.js';
import LoyaltySettings from '../models/LoyaltySettings.js';
import Order from '../models/Order.js';
import PointsTransaction from '../models/PointsTransaction.js';
import Product from '../models/Product.js';
import Reward from '../models/Reward.js';
import User from '../models/User.js';
import ApiError from './apiError.js';
import { runInTransaction } from './mongoTransaction.js';
import logger from '../config/logger.js';

const EARN_KINDS = ['referral_first', 'referral_repeat', 'referral_self', 'purchase'];
/** Order states that settle points. */
const CONFIRM_STATUSES = new Set(['delivered', 'partially_returned']);
const REVERSE_STATUSES = new Set(['cancelled', 'returned']);

export const getLoyaltySettings = () => LoyaltySettings.getSingleton();

export const clientBaseUrl = () => (process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/$/, '');
export const inviteLink = (code) => `${clientBaseUrl()}/home?ref=${encodeURIComponent(code)}`;

// ── Referral code generation ──

const AR_TO_LATIN = {
  ا: 'a', أ: 'a', إ: 'e', آ: 'a', ب: 'b', ت: 't', ث: 'th', ج: 'g', ح: 'h', خ: 'kh', د: 'd',
  ذ: 'z', ر: 'r', ز: 'z', س: 's', ش: 'sh', ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'a', غ: 'gh',
  ف: 'f', ق: 'k', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', ة: 'a', و: 'o', ي: 'y', ى: 'a',
  ئ: 'e', ؤ: 'o', ء: '',
};

/** Common first names: letter by letter they lose their vowels (ندى would be NDA). */
const AR_NAMES = {
  ندى: 'NADA', هدير: 'HADEER', سارة: 'SARA', ساره: 'SARA', منة: 'MENNA', منه: 'MENNA',
  مريم: 'MARIAM', نور: 'NOUR', نورهان: 'NOURHAN', ياسمين: 'YASMIN', آية: 'AYA', اية: 'AYA',
  ايه: 'AYA', أية: 'AYA', إسراء: 'ESRAA', اسراء: 'ESRAA', أسماء: 'ASMAA', اسماء: 'ASMAA',
  فاطمة: 'FATMA', فاطمه: 'FATMA', حبيبة: 'HABIBA', حبيبه: 'HABIBA', سلمى: 'SALMA', رنا: 'RANA',
  رانيا: 'RANIA', دينا: 'DINA', دعاء: 'DOAA', هبة: 'HEBA', هبه: 'HEBA', هند: 'HEND',
  هاجر: 'HAGAR', إيمان: 'EMAN', ايمان: 'EMAN', أمل: 'AMAL', امل: 'AMAL', أميرة: 'AMIRA',
  اميرة: 'AMIRA', شيماء: 'SHAIMAA', ريهام: 'REHAM', ريم: 'REEM', روان: 'RAWAN', رحمة: 'RAHMA',
  رحمه: 'RAHMA', ملك: 'MALAK', جنى: 'JANA', جنا: 'JANA', فرح: 'FARAH', لينا: 'LINA', مي: 'MAI',
  منى: 'MONA', نهى: 'NOHA', نادين: 'NADEEN', شهد: 'SHAHD', بسنت: 'BASSANT', بسمة: 'BASMA',
  بسمه: 'BASMA', محمد: 'MOHAMED', أحمد: 'AHMED', احمد: 'AHMED', محمود: 'MAHMOUD',
  مصطفى: 'MOSTAFA', يوسف: 'YOUSSEF', عمر: 'OMAR', علي: 'ALI', على: 'ALI', حسن: 'HASSAN',
  حسين: 'HUSSEIN', خالد: 'KHALED', كريم: 'KARIM', إبراهيم: 'IBRAHIM', ابراهيم: 'IBRAHIM',
  عبدالله: 'ABDULLAH', زياد: 'ZIAD', مروان: 'MARWAN', طارق: 'TAREK',
};

/** "أحمد محمد" → "AHMED", "Sara Ali" → "SARA" (first name, Latin letters, max 8). */
export const referralCodeBase = (name) => {
  const first = String(name || '').trim().split(/\s+/)[0] || '';
  if (AR_NAMES[first]) return AR_NAMES[first];
  const latin = [...first]
    .map((ch) => (AR_TO_LATIN[ch] !== undefined ? AR_TO_LATIN[ch] : ch))
    .join('')
    .normalize('NFKD')
    .replace(/[^A-Za-z]/g, '')
    .toUpperCase()
    .slice(0, 8);
  return latin.length >= 3 ? latin : `OX${latin}`.padEnd(4, 'X').slice(0, 8);
};

const randomDigits = (length) =>
  String(Math.floor(Math.random() * 10 ** length)).padStart(length, '0');

const findFreeCode = async (name) => {
  const base = referralCodeBase(name);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const code = `${base}${randomDigits(attempt < 6 ? 2 : 4)}`;
    const taken = await Coupon.exists({ code });
    if (!taken) return code;
  }
  return `${base.slice(0, 4)}${Date.now().toString(36).toUpperCase().slice(-6)}`;
};

/** Create (once) the customer's personal referral coupon. Returns the coupon. */
export const ensureReferralCoupon = async (userOrId) => {
  const user =
    // An ObjectId has an `_id` getter too, so it must not be taken for a loaded user.
    typeof userOrId === 'object' && userOrId?._id && !(userOrId instanceof mongoose.Types.ObjectId)
      ? userOrId
      : await User.findById(userOrId).select('name role referralCode referralCoupon');
  if (!user) return null;

  if (user.referralCoupon) {
    const existing = await Coupon.findById(user.referralCoupon);
    if (existing) return existing;
  }
  const owned = await Coupon.findOne({ source: 'referral', owner: user._id });
  if (owned) {
    await User.updateOne({ _id: user._id }, { $set: { referralCode: owned.code, referralCoupon: owned._id } });
    return owned;
  }

  const settings = await getLoyaltySettings();
  let coupon = null;
  for (let attempt = 0; attempt < 3 && !coupon; attempt += 1) {
    try {
      coupon = await Coupon.create({
        code: await findFreeCode(user.name),
        discountType: settings.referralDiscountType,
        discountValue: settings.referralDiscountValue,
        minOrderAmount: settings.referralMinOrder,
        source: 'referral',
        owner: user._id,
        allowRepeatUse: true,
        isActive: true,
      });
    } catch (error) {
      if (error?.code !== 11000) throw error; // code collided between check and insert → retry
    }
  }
  if (!coupon) throw new ApiError('Could not create a referral code', 500);

  await User.updateOne(
    { _id: user._id },
    { $set: { referralCode: coupon.code, referralCoupon: coupon._id } }
  );
  return coupon;
};

/**
 * The dashboard changed the customers' invite discount: every customer's code follows it.
 * Partners' codes keep the partner's own discount or their level's (applyPartnerDiscount decides),
 * and so does a customer who was given a discount of their own; only the minimum order is shared.
 */
export const syncReferralCouponTerms = async (settings) => {
  const [partners, customers] = await Promise.all([
    User.find({ 'partner.isPartner': true, referralCoupon: { $ne: null } }).select('partner referralCoupon').lean(),
    User.find({ 'partner.isPartner': { $ne: true }, codeDiscount: { $ne: null } }).select('referralCoupon').lean(),
  ]);
  const ownIds = [...partners, ...customers].map((u) => u.referralCoupon).filter(Boolean);
  await Coupon.updateMany({ _id: { $in: ownIds } }, { $set: { minOrderAmount: settings.referralMinOrder } });
  const result = await Coupon.updateMany(
    { source: 'referral', _id: { $nin: ownIds } },
    {
      $set: {
        discountType: settings.referralDiscountType,
        discountValue: settings.referralDiscountValue,
        minOrderAmount: settings.referralMinOrder,
      },
    }
  );
  const { applyPartnerDiscount } = await import('../services/partners/program.js');
  for (const partner of partners) await applyPartnerDiscount(partner, settings);
  return result;
};

// ── Balance changes ──

/** Apply a confirmed delta to the user's balance (clamped at 0) and return the new balance. */
const applyBalanceDelta = async (userId, delta, session) => {
  if (delta >= 0) {
    const updated = await User.findOneAndUpdate(
      { _id: userId },
      { $inc: { pointsBalance: delta } },
      { returnDocument: 'after', session, projection: { pointsBalance: 1 } }
    );
    return { applied: delta, balance: updated?.pointsBalance ?? 0 };
  }
  // Negative: never below 0 — take what is there.
  const current = await User.findById(userId).select('pointsBalance').session(session ?? null);
  const take = Math.min(current?.pointsBalance ?? 0, -delta);
  if (take <= 0) return { applied: 0, balance: current?.pointsBalance ?? 0 };
  const updated = await User.findOneAndUpdate(
    { _id: userId, pointsBalance: { $gte: take } },
    { $inc: { pointsBalance: -take } },
    { returnDocument: 'after', session, projection: { pointsBalance: 1 } }
  );
  return { applied: -take, balance: updated?.pointsBalance ?? 0 };
};

/** Confirmed (immediately effective) ledger entry, e.g. signup bonus / admin adjustment. */
export const grantPoints = async ({ userId, points, kind, note = '', createdBy = null, order = null }) => {
  if (!points) return null;
  return runInTransaction(async (session) => {
    const { applied, balance } = await applyBalanceDelta(userId, points, session);
    if (!applied) return null;
    const [row] = await PointsTransaction.create(
      [
        {
          user: userId,
          points: applied,
          kind,
          status: 'confirmed',
          order,
          note,
          createdBy,
          balanceAfter: balance,
          confirmedAt: new Date(),
        },
      ],
      session ? { session } : {}
    );
    return row;
  });
};

// ── Signup ──

/**
 * New account: referral coupon + signup bonus + `referredBy` + welcome email.
 * Never throws — signup must not fail because of loyalty extras.
 */
export const onUserCreated = async (user, { referralCode = null, locale = 'ar', sendWelcome = true } = {}) => {
  try {
    if (!user) return;
    const settings = await getLoyaltySettings();
    if (!settings.enabled) return;

    const coupon = await ensureReferralCoupon(user);

    if (referralCode) {
      const inviter = await Coupon.findOne({
        code: String(referralCode).toUpperCase().trim(),
        source: 'referral',
      }).select('owner');
      if (inviter?.owner && String(inviter.owner) !== String(user._id)) {
        await User.updateOne({ _id: user._id, referredBy: null }, { $set: { referredBy: inviter.owner } });
      }
    }

    if (settings.signupBonusPoints > 0) {
      try {
        await grantPoints({ userId: user._id, points: settings.signupBonusPoints, kind: 'signup_bonus' });
      } catch (error) {
        if (error?.code !== 11000) throw error; // already granted
      }
    }

    if (sendWelcome && user.email && !/@oauth\./i.test(user.email)) {
      const { sendReferralWelcomeEmail } = await import('./loyaltyEmails.js');
      void sendReferralWelcomeEmail({ user, coupon, settings, locale, variant: 'welcome' });
    }
  } catch (error) {
    logger.error(`Loyalty onUserCreated failed for ${user?._id}: ${error.message}`);
  }
};

// ── Orders ──

/** Coupon snapshot fields for an order (stored on Order/PaymentSession for reports). */
export const couponSnapshot = (coupon) => ({
  couponSource: coupon ? coupon.source || 'admin' : null,
  couponOwner: coupon?.source === 'referral' ? coupon.owner ?? null : null,
});

/**
 * Pending points for a freshly placed order. Idempotent (unique ledger index).
 * Owner: self / first-order / repeat rate; buyer: own-purchase rate (not when they ARE the owner).
 */
export const recordOrderPoints = async (order) => {
  // Certified-partner commission is independent of the points program being on.
  void import('../services/partners/program.js').then((m) => m.recordOrderCommission(order));
  try {
    if (!order?.user) return;
    const settings = await getLoyaltySettings();
    if (!settings.enabled) return;

    const buyerId = String(order.user);
    const rows = [];

    let ownerId = order.couponOwner ? String(order.couponOwner) : null;
    if (!ownerId && order.couponId) {
      const coupon = await Coupon.findById(order.couponId).select('source owner');
      if (coupon?.source === 'referral' && coupon.owner) ownerId = String(coupon.owner);
    }

    if (ownerId) {
      let kind;
      let points;
      if (ownerId === buyerId) {
        kind = 'referral_self';
        points = settings.selfUsePoints;
      } else {
        const earlierOrders = await Order.countDocuments({
          pr: null,
          user: order.user,
          _id: { $ne: order._id },
          orderStatus: { $ne: 'cancelled' },
        });
        kind = earlierOrders === 0 ? 'referral_first' : 'referral_repeat';
        points = earlierOrders === 0 ? settings.firstOrderPoints : settings.repeatCustomerPoints;
      }
      if (points > 0) {
        rows.push({ user: ownerId, points, kind, buyer: buyerId, coupon: order.couponId ?? null });
      }
    }

    if (ownerId !== buyerId && settings.ownPurchasePoints > 0) {
      rows.push({ user: buyerId, points: settings.ownPurchasePoints, kind: 'purchase', buyer: buyerId });
    }

    for (const row of rows) {
      try {
        await PointsTransaction.create({ ...row, order: order._id, status: 'pending' });
      } catch (error) {
        if (error?.code !== 11000) throw error;
      }
    }
  } catch (error) {
    logger.error(`Loyalty recordOrderPoints failed for order ${order?._id}: ${error.message}`);
  }
};

const confirmRow = async (row) =>
  runInTransaction(async (session) => {
    // Claim the row first so two concurrent reconciles cannot both credit it.
    const claimed = await PointsTransaction.findOneAndUpdate(
      { _id: row._id, status: 'pending' },
      { $set: { status: 'confirmed', confirmedAt: new Date() } },
      { returnDocument: 'after', session }
    );
    if (!claimed) return;
    const { balance } = await applyBalanceDelta(claimed.user, claimed.points, session);
    claimed.balanceAfter = balance;
    await claimed.save({ session });
  });

const reverseRow = async (row, reason) =>
  runInTransaction(async (session) => {
    if (row.status === 'pending') {
      await PointsTransaction.updateOne(
        { _id: row._id, status: 'pending' },
        { $set: { status: 'reversed', reversedAt: new Date(), note: reason } },
        { session }
      );
      return;
    }
    const claimed = await PointsTransaction.findOneAndUpdate(
      { _id: row._id, status: 'confirmed' },
      { $set: { status: 'reversed', reversedAt: new Date() } },
      { returnDocument: 'after', session }
    );
    if (!claimed) return;
    const { applied, balance } = await applyBalanceDelta(claimed.user, -claimed.points, session);
    await PointsTransaction.create(
      [
        {
          user: claimed.user,
          points: applied,
          kind: 'reversal',
          status: 'confirmed',
          order: claimed.order,
          note: reason,
          balanceAfter: balance,
          confirmedAt: new Date(),
        },
      ],
      session ? { session } : {}
    );
  });

/** Give coupon usage back once when an order is cancelled/refunded (it was counted at checkout). */
const releaseCouponUsage = async (order) => {
  // B2B orders without a customer never counted a use.
  if (!order.couponId || !(order.user || order.guest) || order.couponUsageReleasedAt) return;
  const phone = order.shippingAddress?.phone;
  const marked = await Order.updateOne(
    { _id: order._id, couponUsageReleasedAt: null },
    { $set: { couponUsageReleasedAt: new Date() } }
  );
  if (!marked.modifiedCount) return;
  // Keep the customer in usedBy if another live order still used the same coupon.
  const stillUsed = await Order.exists({
    _id: { $ne: order._id },
    ...(order.user ? { user: order.user } : { user: null, 'shippingAddress.phone': phone }),
    couponId: order.couponId,
    orderStatus: { $ne: 'cancelled' },
    paymentStatus: { $ne: 'refunded' },
  });
  await Coupon.updateOne(
    { _id: order.couponId, usageCount: { $gt: 0 } },
    { $inc: { usageCount: -1 }, ...(stillUsed ? {} : { $pull: order.user ? { usedBy: order.user } : { usedByPhones: phone } }) }
  );
};

/**
 * Settle an order's points from its CURRENT state. Safe to call any number of times, from any
 * status-change path (admin update, Bosta webhook, cancel, refund, returns).
 */
export const reconcileOrderPoints = async (orderOrId) => {
  try {
    const order =
      typeof orderOrId === 'object' && orderOrId?.orderStatus
        ? orderOrId
        : await Order.findById(orderOrId)
            .select('user guest shippingAddress.phone orderStatus paymentStatus couponId couponUsageReleasedAt')
            .lean();
    if (!order) return;
    void import('../services/partners/program.js').then((m) => m.reconcileOrderCommission(order._id));
    // PR orders: tell the partner when it ships. Sales campaigns: recount the code's orders.
    void import('./prOrders.js').then((m) => m.afterPrOrderChange(order._id));
    void import('../services/partners/campaigns/index.js').then((m) => m.onOrderChanged(order._id));

    const reversed = REVERSE_STATUSES.has(order.orderStatus) || order.paymentStatus === 'refunded';
    const confirmed = !reversed && CONFIRM_STATUSES.has(order.orderStatus);

    if (reversed) await releaseCouponUsage(order);
    if (!reversed && !confirmed) return;

    const rows = await PointsTransaction.find({
      order: order._id,
      kind: { $in: EARN_KINDS },
      status: reversed ? { $in: ['pending', 'confirmed'] } : 'pending',
    });
    for (const row of rows) {
      if (reversed) await reverseRow(row, `Order ${order.orderStatus === 'returned' ? 'returned' : 'cancelled'}`);
      else await confirmRow(row);
    }
  } catch (error) {
    logger.error(`Loyalty reconcile failed for order ${orderOrId?._id ?? orderOrId}: ${error.message}`);
  }
};

/** Settle every pending row of one user (or everyone) — safety net for missed hooks. */
export const reconcilePendingPoints = async ({ userId = null } = {}) => {
  const filter = { status: 'pending', order: { $ne: null } };
  if (userId) filter.$or = [{ user: userId }, { buyer: userId }];
  const orderIds = await PointsTransaction.distinct('order', filter);
  for (const orderId of orderIds) await reconcileOrderPoints(orderId);
};

// ── Rewards ──

/**
 * Spend points on a catalog reward → personal single-use coupon (and the free product goes
 * into the cart). Returns { coupon, reward, balance }.
 */
export const redeemReward = async (userId, rewardId) => {
  const reward = await Reward.findOne({ _id: rewardId, isActive: true });
  if (!reward) throw new ApiError('This reward is not available', 404);
  if (reward.audience === 'partners') {
    const buyer = await User.findById(userId).select('partner.isPartner').lean();
    if (!buyer?.partner?.isPartner) throw new ApiError('This reward is for certified partners', 403);
  }
  if (reward.type === 'freeProduct') {
    const product = await Product.findById(reward.product).select('isActive stock');
    if (!product?.isActive || product.stock <= 0) {
      throw new ApiError('The free product is out of stock right now', 409);
    }
  }

  const result = await runInTransaction(async (session) => {
    const debited = await User.findOneAndUpdate(
      { _id: userId, pointsBalance: { $gte: reward.pointsCost } },
      { $inc: { pointsBalance: -reward.pointsCost } },
      { returnDocument: 'after', session, projection: { pointsBalance: 1 } }
    );
    if (!debited) throw new ApiError('Not enough points for this reward', 400);

    const code = `RW${Date.now().toString(36).toUpperCase().slice(-6)}${randomDigits(2)}`;
    const discountType =
      reward.type === 'fixed' ? 'fixed' : reward.type === 'percentage' ? 'percentage' : reward.type;
    const [coupon] = await Coupon.create(
      [
        {
          code,
          discountType,
          discountValue: reward.value,
          freeProduct: reward.type === 'freeProduct' ? reward.product : null,
          minOrderAmount: reward.minOrderAmount,
          maxUsage: 1,
          expiresAt: new Date(Date.now() + reward.validityDays * 24 * 60 * 60 * 1000),
          source: 'reward',
          assignedTo: userId,
          reward: reward._id,
          isActive: true,
        },
      ],
      session ? { session } : {}
    );
    await PointsTransaction.create(
      [
        {
          user: userId,
          points: -reward.pointsCost,
          kind: 'redeem',
          status: 'confirmed',
          reward: reward._id,
          coupon: coupon._id,
          note: reward.nameEn,
          balanceAfter: debited.pointsBalance,
          confirmedAt: new Date(),
        },
      ],
      session ? { session } : {}
    );
    return { coupon, balance: debited.pointsBalance };
  });

  // Free product: drop one unit in the bag so the reward is visible right away.
  if (reward.type === 'freeProduct') {
    const cart = (await Cart.findOne({ user: userId })) ?? new Cart({ user: userId, items: [] });
    const product = await Product.findById(reward.product).select('price priceAfterDiscount');
    const hasLine = cart.items.some((item) => String(item.product) === String(reward.product));
    if (!hasLine && product) {
      cart.items.push({
        product: reward.product,
        quantity: 1,
        price: product.priceAfterDiscount ?? product.price,
      });
      await cart.save();
    }
  }

  return { ...result, reward };
};

/** Points summary for the header strip / account (after settling pending rows). */
export const getPointsSummary = async (userId) => {
  await reconcilePendingPoints({ userId });
  const [user, pendingAgg, lifetimeAgg, welcomeRow] = await Promise.all([
    User.findById(userId).select('pointsBalance referralCode referralCoupon onboarding partner.isPartner partner.status'),
    PointsTransaction.aggregate([
      { $match: { user: new mongoose.Types.ObjectId(String(userId)), status: 'pending' } },
      { $group: { _id: null, points: { $sum: '$points' } } },
    ]),
    PointsTransaction.aggregate([
      {
        $match: {
          user: new mongoose.Types.ObjectId(String(userId)),
          status: 'confirmed',
          points: { $gt: 0 },
        },
      },
      { $group: { _id: null, points: { $sum: '$points' } } },
    ]),
    PointsTransaction.findOne({ user: userId, kind: 'signup_bonus', status: 'confirmed' }).select('points').lean(),
  ]);
  return {
    balance: user?.pointsBalance ?? 0,
    /** Welcome points this customer got (shown counting up in the rewards tour). */
    welcomeBonus: welcomeRow?.points ?? 0,
    pending: pendingAgg[0]?.points ?? 0,
    lifetime: lifetimeAgg[0]?.points ?? 0,
    referralCode: user?.referralCode ?? null,
    rewardsTourSeenAt: user?.onboarding?.rewardsTourSeenAt ?? null,
    isPartner: Boolean(user?.partner?.isPartner),
    /** Active or paused: a paused partner still opens the dashboard to withdraw. */
    hasPartnerPortal: Boolean(user?.partner?.isPartner) || user?.partner?.status === 'suspended',
  };
};
