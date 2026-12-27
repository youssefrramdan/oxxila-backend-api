// src/services/partners/dashboard.js — what the partner dashboard pages show (also used by the team's partner page).
import { contactEmail } from './access.js';
import { problemsOf } from './addresses.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import PartnerApplication from '../../models/PartnerApplication.js';
import logger from '../../config/logger.js';
import User from '../../models/User.js';
import WithdrawalRequest from '../../models/WithdrawalRequest.js';
import { ensureReferralCoupon, inviteLink } from '../../utils/loyalty.js';
import { isDemoPartner } from './demo.js';
import { NET_BASE, deliveredBetween, standing } from './ledger.js';
import { levelStatus, monthOf, previousMonthOf, deliveredSalesByPartner } from './levels.js';
import { unreadMessagesOf } from './messages.js';
import { customersOf } from './sources.js';
import { missingAccounts } from './accounts.js';
import { funnelOf } from './tracking.js';
import { methodView } from './payouts.js';
import { OPEN_WITHDRAWAL, challengeBoard, evaluatePartner, getPartnerSettings, isPartner, partnerBalance, roundMoney, activeBoost, baseRateFor, maskName, planRate, tierFor } from './program.js';
import { DAY, oid, orderRef } from './shared.js';
import { effectiveTabs } from './view.js';

/** Delivered sales per Cairo month for the last `count` months (oldest first). */
export const monthlyDelivered = async (partnerId, count = 5, now = new Date()) => {
  const months = [];
  let cursor = monthOf(now);
  for (let i = 0; i < count; i += 1) {
    months.unshift(cursor);
    cursor = monthOf(new Date(+cursor.start - 1));
  }
  const rows = await CommissionTransaction.aggregate([
    { $match: { partner: oid(partnerId), ...deliveredBetween(months[0].start, months.at(-1).end) } },
    { $group: { _id: { $dateToString: { format: '%Y-%m', date: { $ifNull: ['$deliveredAt', '$availableAt'] }, timezone: 'Africa/Cairo' } }, sales: { $sum: NET_BASE } } },
  ]);
  return months.map((m) => ({ month: m.key, sales: roundMoney(rows.find((r) => r._id === m.key)?.sales ?? 0) }));
};

/**
 * Prizes are counted when an order or a post changes. Opening the home page counts them once more as a safety net,
 * after the answer has gone out (the page would wait for four extra trips to the database) and at most once a minute.
 */
const RECOUNT_EVERY_MS = 60_000;
const recountedAt = new Map();
const recountPrizes = (user) => {
  const id = String(user._id);
  const now = Date.now();
  if (now - (recountedAt.get(id) ?? 0) < RECOUNT_EVERY_MS) return;
  recountedAt.set(id, now);
  evaluatePartner(user._id, { user }).catch((error) => logger.error(`Prize recount failed for ${id}: ${error.message}`));
};

export const buildHome = async (user) => {
  const settings = await getPartnerSettings();
  const suspended = !isPartner(user);
  const month = monthOf();
  const lastMonth = previousMonthOf();
  const tabsBoard = effectiveTabs(user, settings);
  const { homeExtras } = await import('./campaigns/index.js');
  // Everything is read at once: each wait in a row is one more trip to the database.
  const [messages, balance, rate, board, coupon, extras, level, months, placed, ordersEver, orders, lastSales, customers, funnel, demo] = await Promise.all([
    unreadMessagesOf(user._id),
    partnerBalance(user._id),
    rateView(user, settings),
    tabsBoard.challenges ? challengeBoard(user) : [],
    ensureReferralCoupon(user),
    homeExtras(user, user.partner?.locale === 'en' ? 'en' : 'ar'),
    levelStatus(user, settings),
    monthlyDelivered(user._id, 6),
    CommissionTransaction.aggregate([
      { $match: { partner: oid(user._id), kind: 'order', createdAt: { $gte: month.start, $lt: month.end } } },
      { $group: { _id: { $cond: [{ $gt: ['$voidedAt', null] }, 'reversed', '$status'] }, orders: { $sum: 1 }, sales: { $sum: NET_BASE }, commission: { $sum: '$amount' } } },
    ]),
    CommissionTransaction.countDocuments({ partner: user._id, kind: 'order' }),
    recentOrders(user._id, 8),
    deliveredSalesByPartner(lastMonth.start, lastMonth.end, [user._id]),
    customersOf(user._id, month.start, month.end),
    funnelOf(user._id, month.start, month.end),
    isDemoPartner(user._id),
  ]);
  if (!suspended) recountPrizes(user);
  const delivered = level.monthSales;
  const previous = lastSales.get(String(user._id)) ?? 0;
  const challenges = board.slice(0, 3);
  // This month's orders with the code, by what happened to them.
  const byState = { onway: { count: 0, commission: 0 }, holding: { count: 0, commission: 0 }, available: { count: 0, commission: 0 }, cancelled: { count: 0, commission: 0 } };
  for (const g of placed) {
    const s = byState[rowState({ status: g._id })];
    s.count += g.orders;
    s.commission = roundMoney(s.commission + g.commission);
  }
  const live = placed.filter((g) => g._id !== 'reversed');
  const levelUp = levelUpNotice(user, settings);
  return {
    state: suspended ? 'suspended' : 'active',
    /** Sample numbers, shown as sample. */
    demo,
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
      holding: balance.holding,
      withdrawn: balance.withdrawn,
      inWithdrawal: balance.inWithdrawal,
      earned: balance.earned,
    },
    /** Store points, apart from the commission money. */
    points: user.pointsBalance ?? 0,
    minWithdrawal: settings.partnerMinWithdrawal,
    payoutDays: settings.partnerPayoutDays ?? 3,
    month: {
      key: month.key,
      start: month.start,
      end: month.end,
      /** Delivered this month: what level progress counts. */
      sales: delivered,
      /** Placed with the code this month and not cancelled. */
      placedSales: roundMoney(live.reduce((n, g) => n + g.sales, 0)),
      orders: live.reduce((n, g) => n + g.orders, 0),
      byState,
      customers,
      previousSales: previous,
      changePercent: previous > 0 ? Math.round(((delivered - previous) / previous) * 100) : null,
    },
    months,
    sources: funnel.sources,
    traffic: funnel.totals,
    level,
    levelUp,
    challenges,
    todo: extras.todo,
    ...messages,
    banner: extras.banner,
    recentOrders: orders,
    tabs: tabsBoard,
    view: user.partner?.view || 'full',
  };
};

export const buildLevels = async (user) => {
  const settings = await getPartnerSettings();
  const [level, rate, coupon] = await Promise.all([levelStatus(user, settings), rateView(user, settings), ensureReferralCoupon(user)]);
  return { ...level, rate, discount: coupon.discountValue, tabs: effectiveTabs(user, settings) };
};

export const buildMoney = async (user, { filter = 'all', page = 1, limit = 20 } = {}) => {
  const settings = await getPartnerSettings();
  const payoutDays = settings.partnerPayoutDays ?? 3;
  const take = page * limit;
  const ledgerFilter = { partner: user._id };
  if (filter === 'onway') ledgerFilter.status = 'pending';
  if (filter === 'holding') ledgerFilter.status = 'holding';
  if (filter === 'available') ledgerFilter.status = 'available';
  const wantLedger = filter !== 'withdrawals';
  const wantWithdrawals = filter === 'all' || filter === 'withdrawals';

  const [balance, ledger, ledgerTotal, withdrawals, withdrawalTotal, open] = await Promise.all([
    partnerBalance(user._id),
    wantLedger
      ? CommissionTransaction.find(ledgerFilter)
          .sort({ createdAt: -1 })
          .limit(take)
          .populate('buyer', 'name')
          .populate('order', 'orderStatus deliveredAt customerName')
          .populate({ path: 'award', select: 'challenge', populate: { path: 'challenge', select: 'nameAr nameEn' } })
          .populate('campaign', 'titleAr titleEn')
          .populate('reverses', 'kind')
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
    demo: await isDemoPartner(user._id),
    balance: { available: balance.available, onTheWay: balance.pending, holding: balance.holding, withdrawn: balance.withdrawn, inWithdrawal: balance.inWithdrawal, earned: balance.earned },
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

export const buildAccount = async (user) => {
  const [contact, coupon, fullUser, social] = await Promise.all([
    contactEmail(user),
    ensureReferralCoupon(user),
    User.findById(user._id).select('+password passwordChangedAt name email phone createdAt authProvider').lean(),
    socialOf(user),
  ]);
  return {
    name: fullUser.name,
    email: /@oauth\./i.test(fullUser.email) ? '' : fullUser.email,
    /** Where program emails go, and what is wrong with that address when something is. */
    contactEmail: contact,
    contactProblem: (await problemsOf([user])).get(String(user._id))?.codes.find((c) => c !== 'DUPLICATE') ?? null,
    phone: fullUser.phone || '',
    since: user.partner?.since ?? null,
    code: coupon.code,
    ...social,
    /** Required accounts still not saved (what shows above may come from their application). */
    missing: missingAccounts(user),
    locale: user.partner?.locale || 'ar',
    emailPrefs: { campaigns: user.partner?.emailPrefs?.campaigns !== false, challenges: user.partner?.emailPrefs?.challenges !== false, tips: user.partner?.emailPrefs?.tips !== false },
    /** false = signs in with Google or Facebook, so there is no password to change */
    hasPassword: Boolean(fullUser.password),
    passwordChangedAt: fullUser.passwordChangedAt ?? null,
    payoutMethods: (user.partner?.payoutMethods ?? []).map(methodView),
    minWithdrawal: (await getPartnerSettings()).partnerMinWithdrawal,
    state: isPartner(user) ? 'active' : 'suspended',
  };
};


/** The rate the partner earns now, and where it comes from. */
export const rateView = async (user, settings) => {
  const boost = await activeBoost(user._id);
  const tierOn = Boolean(settings.partnersHub?.tiersEnabled);
  const tier = tierOn ? tierFor(user, settings) : null;
  const base = baseRateFor(user, settings);
  const normal = tier?.commissionRate ?? settings.partnerCommissionRate ?? 20;
  return {
    base,
    boost: boost.boost,
    boostUntil: boost.until,
    total: roundMoney(base + boost.boost),
    levelRate: tier?.commissionRate ?? null,
    normal,
    plan: user.partner?.rateMode ?? null,
    bonus: user.partner?.rateMode === 'bonus' ? user.partner.rateBonus ?? 0 : 0,
    /** What the base rate comes from: a deal better than the normal rate, the level, or the programme default. */
    source: base > normal ? 'personal' : tier ? 'level' : 'default',
  };
};

export const recentOrders = async (partnerId, limit) => {
  const rows = await CommissionTransaction.find({ partner: partnerId, kind: 'order' })
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate('buyer', 'name')
    .populate('order', 'orderStatus deliveredAt createdAt customerName')
    .lean();
  return rows.map((row) => ({
    _id: row._id,
    orderId: row.order?._id ?? null,
    orderRef: orderRef(row.order?._id ?? row.demo?.order),
    createdAt: row.createdAt,
    deliveredAt: row.order?.deliveredAt ?? row.demo?.deliveredAt ?? null,
    customer: maskName(row.buyer?.name ?? row.order?.customerName ?? row.demo?.customer),
    base: row.base,
    rate: row.rate,
    commission: row.amount,
    /** onway = not delivered yet · holding = delivered, inside the returns window · available = yours · cancelled = cancelled or returned */
    state: rowState(row),
    review: reviewOf(row),
    releaseAt: row.releaseAt ?? null,
  }));
};

/** The "you moved up" dialog: shown once, for two weeks after the move. */
export const levelUpNotice = (user, settings) => {
  const { tierSince, tierFrom, tierSeenAt, tier } = user.partner ?? {};
  if (!settings.partnersHub?.tiersEnabled || !tierSince || !tierFrom) return null;
  if (Date.now() - +new Date(tierSince) > 14 * DAY) return null;
  if (tierSeenAt && +new Date(tierSeenAt) >= +new Date(tierSince)) return null;
  const from = settings.partnerTiers.find((t) => t.key === tierFrom);
  const to = settings.partnerTiers.find((t) => t.key === tier);
  if (!from || !to || to.minMonthlySales <= from.minMonthlySales) return null;
  return {
    from: { key: from.key, nameAr: from.nameAr, nameEn: from.nameEn, commissionRate: shownRate(settings, planRate(user.partner, from.commissionRate)) },
    to: { key: to.key, nameAr: to.nameAr, nameEn: to.nameEn, commissionRate: shownRate(settings, planRate(user.partner, to.commissionRate)) },
    at: tierSince,
    keptUntil: user.partner.tierKeptUntil ?? null,
  };
};

export const ledgerRow = (row) => ({
  _id: row._id,
  type: row.kind,
  at: row.createdAt,
  amount: row.amount,
  /** Taken back after it was available: the row stays as it was and a reversal row beside it takes the money. */
  state: row.voidedAt ? 'available' : rowState(row),
  takenBack: Boolean(row.voidedAt),
  review: reviewOf(row),
  of: row.reverses?.kind ?? null,
  campaign: row.campaign?.titleAr ? { nameAr: row.campaign.titleAr, nameEn: row.campaign.titleEn } : null,
  note: row.note || '',
  /** When it can be withdrawn, while it waits for the returns window. */
  releaseAt: row.status === 'holding' ? row.releaseAt : null,
  orderId: row.order?._id ?? null,
  orderRef: orderRef(row.order?._id ?? row.demo?.order),
  orderState: row.order?.orderStatus ?? row.demo?.orderStatus ?? null,
  deliveredAt: row.order?.deliveredAt ?? row.demo?.deliveredAt ?? null,
  availableAt: row.availableAt,
  base: row.base,
  // `rate` + `boost` is what the order pays, so a challenge's extra comes off the saved rate, which has it inside.
  rate: row.lines?.length || row.rate == null ? row.rate : roundMoney(row.rate - (row.boost ?? 0)),
  // A boost campaign pays a higher rate on some lines: show the blended rate as rate + extra.
  boost: row.lines?.length && row.base > 0 ? Math.max(0, Math.round((row.amount / row.base * 100 - (row.rate ?? 0)) * 10) / 10) : row.boost,
  customer: ((name) => (name ? maskName(name) : null))(row.buyer?.name ?? row.order?.customerName ?? row.demo?.customer),
  challenge: row.award?.challenge ? { nameAr: row.award.challenge.nameAr, nameEn: row.award.challenge.nameEn } : null,
  reference: null,
  method: null,
  dueAt: null,
});

export const withdrawalRow = (w, payoutDays) => ({
  _id: w._id,
  type: 'withdrawal',
  at: w.createdAt,
  amount: -w.amount,
  /** requested → approved → paid, or rejected, or cancelled by the partner */
  state: { pending: 'requested', approved: 'approved', paid: 'paid', rejected: 'rejected', cancelled: 'cancelled' }[w.status],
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
  hasReceipt: w.status === 'paid' && Boolean(w.receipt),
});

export const socialOf = async (user) => {
  const application = await PartnerApplication.findOne({ user: user._id, status: 'approved' }).sort({ createdAt: -1 }).select('instagram facebook tiktok whatsapp').lean();
  return {
    instagram: user.partner?.instagram || application?.instagram || '',
    facebook: user.partner?.facebook || application?.facebook || '',
    tiktok: user.partner?.tiktok || application?.tiktok || '',
  };
};

const STATES = { pending: 'onway', holding: 'holding', available: 'available', reversed: 'cancelled' };
/** open = the team is reviewing the order, refused = they cancelled its commission. */
export const reviewOf = (row) => (['open', 'refused'].includes(row.review) ? row.review : null);
export const rowState = (row) => STATES[standing(row)];

// ── Home ──
