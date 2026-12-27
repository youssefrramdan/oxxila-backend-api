// src/services/partners/program.js
//
// Certified partners: commission on orders placed with their code, challenges counted from those
// orders, and the money balance they can withdraw.
//
//  - Commission = (subtotal − discounts) × rate. Rate = partner rate (or the program default) +
//    any boost won from a challenge in the current period. Starts PENDING, becomes HOLDING when
//    the order is delivered, AVAILABLE after the returns window, REVERSED on cancel/return. What
//    changes after that is a reversal row (ledger.js).
//  - Challenges count orders the moment they are placed. Reaching a level creates a pending
//    award; it is paid once enough of those orders are past their returns window, cancelled if the
//    count drops, and taken back if it drops after that.
//  - Balance to withdraw = available credits − open/paid withdrawal requests.
import logger from '../../config/logger.js';
import ChallengeAward from '../../models/ChallengeAward.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import Coupon from '../../models/Coupon.js';
import LoyaltySettings from '../../models/LoyaltySettings.js';
import Order from '../../models/Order.js';
import PartnerChallenge from '../../models/PartnerChallenge.js';
import User from '../../models/User.js';
import WithdrawalRequest from '../../models/WithdrawalRequest.js';
import { SALE_FIELDS, isOwnOrder, isSelfSale, ownerOfSale, soldBy } from './attribution.js';
import { capsOf, markMargin, rateLimit, shownRate, underCap } from './caps.js';
import { demoSales, isDemoPartner } from './demo.js';
import { givePrize } from './budget.js';
import { addRow, isSettled, releaseDue, settleOpenOrders, settleOrder, settleTo, withOpenReturn, withoutRefused } from './ledger.js';
import { memo } from './requestMemo.js';
import { DAY, oid } from './shared.js';
import { duePrizes, stepOf } from './prizes.js';

export const roundMoney = (value) => Math.round((Number(value) || 0) * 100) / 100;

export const LIVE_ORDER = { orderStatus: { $nin: ['cancelled', 'returned'] }, paymentStatus: { $ne: 'refunded' } };
export const DELIVERED = ['delivered', 'partially_returned'];
export const OPEN_WITHDRAWAL = ['pending', 'approved'];

// ── Cairo calendar ──

const cairoFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
export const cairoParts = (date) => {
  const parts = Object.fromEntries(cairoFmt.formatToParts(date).map((p) => [p.type, p.value]));
  return { y: +parts.year, m: +parts.month, d: +parts.day, h: +parts.hour, mi: +parts.minute, s: +parts.second };
};
/** UTC instant of Cairo midnight for a Cairo calendar date. */
export const cairoMidnight = (y, m, d) => {
  const guess = new Date(Date.UTC(y, m - 1, d));
  const p = cairoParts(guess);
  const offset = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - guess.getTime();
  return new Date(guess.getTime() - offset);
};
const isoDay = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** The window a challenge counts in at `now`: { key, start, end } (end exclusive) or null. */
export const periodWindow = (challenge, now = new Date()) => {
  const { y, m, d } = cairoParts(now);
  if (challenge.period === 'day') {
    const start = cairoMidnight(y, m, d);
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    return { key: isoDay(y, m, d), start, end: cairoMidnight(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate()) };
  }
  if (challenge.period === 'week') {
    // Egyptian week: Saturday → Friday.
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 Sun … 6 Sat
    const back = (dow + 1) % 7;
    const first = new Date(Date.UTC(y, m - 1, d - back));
    const after = new Date(Date.UTC(y, m - 1, d - back + 7));
    const fy = first.getUTCFullYear();
    const fm = first.getUTCMonth() + 1;
    const fd = first.getUTCDate();
    return {
      key: `W${isoDay(fy, fm, fd)}`,
      start: cairoMidnight(fy, fm, fd),
      end: cairoMidnight(after.getUTCFullYear(), after.getUTCMonth() + 1, after.getUTCDate()),
    };
  }
  if (challenge.period === 'month') {
    const next = new Date(Date.UTC(y, m, 1));
    return {
      key: `${y}-${String(m).padStart(2, '0')}`,
      start: cairoMidnight(y, m, 1),
      end: cairoMidnight(next.getUTCFullYear(), next.getUTCMonth() + 1, 1),
    };
  }
  if (!challenge.startsAt || !challenge.endsAt) return null;
  return { key: 'range', start: new Date(challenge.startsAt), end: new Date(challenge.endsAt) };
};

// ── Settings / rates ──

export const getPartnerSettings = () => LoyaltySettings.getSingleton();

export const isPartner = (user) => Boolean(user?.partner?.isPartner);

export const tierFor = (user, settings) =>
  settings.partnerTiers?.find((t) => t.key === (user?.partner?.tier || 'basic')) ?? null;

/**
 * The rate a partner's plan gives on a level that pays `levelRate` (null = levels are off).
 *  - fixed: their own number, whatever the level.
 *  - bonus: the level's rate (or the program default) plus their extra, up to 100.
 *  - level: the level's rate, nothing of their own.
 *  - no mode (set before the modes): the higher of the level's rate and their own number.
 */
export const planRate = (partner, levelRate, fallback = 20) => {
  const own = partner?.commissionRate ?? null;
  const normal = levelRate ?? fallback;
  if (partner?.rateMode === 'level') return normal;
  if (partner?.rateMode === 'bonus') return roundMoney(Math.min(100, normal + (partner.rateBonus ?? 0)));
  if (partner?.rateMode === 'fixed') return own ?? normal;
  return levelRate != null ? Math.max(levelRate, own ?? 0) : own ?? fallback;
};

const agreedRateFor = (user, settings) => {
  const tier = settings.partnersHub?.tiersEnabled ? tierFor(user, settings) : null;
  return planRate(user?.partner, tier?.commissionRate ?? null, settings.partnerCommissionRate ?? 20);
};

/** What the partner earns now, before challenge boosts, and never over the owner's commission limit. */
export const baseRateFor = (user, settings) => shownRate(settings, agreedRateFor(user, settings));

/** Extra % won from challenge boosts that is active at `at`. */
export const activeBoost = async (partnerId, at = new Date()) => {
  const awards = await ChallengeAward.find({
    partner: partnerId,
    rewardType: 'boost',
    status: { $in: ['pending', 'confirmed'] },
    periodStart: { $lte: at },
    periodEnd: { $gt: at },
  })
    .select('value periodEnd')
    .lean();
  return {
    boost: awards.reduce((sum, a) => sum + (a.value || 0), 0),
    until: awards.length ? new Date(Math.max(...awards.map((a) => +a.periodEnd))) : null,
  };
};

/** Commission base of an order: what the items cost after discounts and without what came back, no shipping. */
export const commissionBase = (order) => roundMoney(Math.max(0, (order.subtotal || 0) - (order.discountAmount || 0) - (order.returnedAmount || 0)));

// ── Order hooks ──

const ownerOf = async (order) => {
  if (order.attribution || order.couponOwner) return ownerOfSale(order);
  if (!order.couponId) return null;
  const coupon = await Coupon.findById(order.couponId).select('source owner').lean();
  return coupon?.source === 'referral' && coupon.owner ? String(coupon.owner) : null;
};

/** Pending commission for a freshly placed order. Idempotent. Never throws. */
export const recordOrderCommission = async (order) => {
  try {
    if (!order?._id) return;
    const ownerId = await ownerOf(order);
    if (!ownerId) return;
    const [owner, settings] = await Promise.all([
      User.findById(ownerId).select('partner phone phones').lean(),
      getPartnerSettings(),
    ]);
    if (!isPartner(owner)) return;
    const self = isOwnOrder(owner, { userId: order.user, phone: order.shippingAddress?.phone });
    if (self && !settings.partnerSelfCommission) return;

    const { boost } = await activeBoost(ownerId, order.createdAt ?? new Date());
    const own = agreedRateFor(owner, settings);
    const limit = rateLimit(capsOf(settings), order);
    const rate = underCap(own + boost, limit);
    const base = commissionBase(order);
    // A running boost campaign pays more on some products: the commission is then split by line.
    let split = null;
    try {
      const { boostFor } = await import('./campaigns/index.js');
      split = await boostFor(order, ownerId, owner, settings, rate, limit);
    } catch (error) {
      logger.error(`Boost campaign lookup failed for order ${order._id}: ${error.message}`);
    }
    const created = await addRow({
      key: `order:${order._id}`,
      partner: ownerId,
      kind: 'order',
      amount: split ? split.amount : roundMoney((base * rate) / 100),
      status: 'pending',
      order: order._id,
      buyer: order.user ?? null,
      via: order.couponVia ?? null,
      // The day of the sale, so a report counts it in the same days as the store's sales, even if it is noted late.
      ...(order.createdAt ? { createdAt: order.createdAt } : {}),
      base,
      rate,
      boost: Math.max(0, Math.min(boost, roundMoney(rate - own))),
      ...(rate < own + boost ? { cappedFrom: own + boost } : {}),
      ...(split ? { lines: split.lines, campaignBoost: split.campaignBoost } : {}),
    });
    if (split) {
      const { addBoostUsage, finishSpentBoosts } = await import('./campaigns/index.js');
      if (created) await finishSpentBoosts([...split.usage.keys()]);
      else await addBoostUsage(split.usage, -1);
    }
    if (created) await markMargin(order, created, settings).catch((error) => logger.error(`Margin check failed for order ${order._id}: ${error.message}`));
    if (created) {
      const { assessOrder } = await import('./risk.js');
      await assessOrder(order._id).catch((error) => logger.error(`Risk check failed for order ${order._id}: ${error.message}`));
    }
    await evaluatePartner(ownerId);
    if (created) {
      const { tellNewSales } = await import('./automation.js');
      void tellNewSales(ownerId);
    }
  } catch (error) {
    logger.error(`Partner commission failed for order ${order?._id}: ${error.message}`);
  }
};

/** Settle an order's commission from its current state. Safe to call repeatedly. */
export const reconcileOrderCommission = async (orderId) => {
  try {
    const done = await settleOrder(orderId);
    if (!done?.order) return;
    const { row, order, shrunk } = done;
    const { onOrderSettled } = await import('./risk.js');
    await onOrderSettled(row, order);
    if (shrunk) await reviewPaidAwards(row.partner, order.createdAt);
    await evaluatePartner(row.partner);
    // A delivered order can lift the partner to the next level right away.
    const { evaluateTier } = await import('./levels.js');
    await evaluateTier(row.partner);
  } catch (error) {
    logger.error(`Partner commission reconcile failed for order ${orderId}: ${error.message}`);
  }
};

/** Make available what finished its returns window. */
export const releaseDueCommissions = (partnerId = null) => releaseDue(partnerId);

// ── Challenges ──

/** Challenges this partner takes part in (active, not hidden for them). */
export const challengesFor = async (partner, { includeHidden = false } = {}) => {
  const hidden = new Set((partner.partner?.hiddenChallenges ?? []).map(String));
  const list = await memo(`challengesFor|${partner._id}`, () =>
    PartnerChallenge.find({
      isActive: true,
      $or: [{ audience: 'all' }, { audience: 'some', partners: partner._id }],
    })
      .sort({ sortOrder: 1, createdAt: 1 })
      .lean()
  );
  return list
    .map((c) => ({ ...c, hiddenForPartner: c.audience === 'all' && hidden.has(String(c._id)) }))
    .filter((c) => includeHidden || !c.hiddenForPartner);
};

const firstBy = async (field, values) =>
  values.length
    ? Order.aggregate([
        { $match: { [field]: { $in: values }, pr: null, ...LIVE_ORDER } },
        { $sort: { createdAt: 1 } },
        { $group: { _id: `$${field}`, first: { $first: '$_id' } } },
      ])
    : [];

/** Which of these orders are the buyer's first: by account, and by phone for who ordered without one. */
export const firstOrders = async (orders) => {
  const users = [...new Set(orders.filter((o) => o.user).map((o) => String(o.user)))].sort();
  const phones = [...new Set(orders.filter((o) => !o.user && o.shippingAddress?.phone).map((o) => o.shippingAddress.phone))].sort();
  const firsts = await memo(`firstOrders|${[...users, ...phones].join(',')}`, () => Promise.all([firstBy('user', users.map(oid)), firstBy('shippingAddress.phone', phones)]));
  return new Set(firsts.flat().map((f) => String(f.first)));
};

/**
 * Progress of one partner on one metric inside [start, end).
 * Returns { live, delivered } — live counts every order not cancelled/returned. With `settled`, also the orders that
 * can no longer come back: that is what a prize is paid on.
 */
export const measure = async (partnerId, metric, start, end, settings, { settled = false } = {}) => {
  if (metric === 'content') {
    const { freeApprovedCount } = await import('./content/challengeMetric.js');
    const n = (await freeApprovedCount([partnerId], start, end)).get(String(partnerId)) ?? 0;
    return { live: n, delivered: n, ...(settled ? { settled: n } : {}) };
  }
  const match = {
    pr: null,
    ...soldBy([partnerId]),
    createdAt: { $gte: start, $lt: end },
    ...LIVE_ORDER,
  };
  // Read only: the same orders serve every metric counted over the same window in this request.
  const sales = await memo(`measureOrders|${partnerId}|${+start}|${+end}`, async () =>
    (await Promise.all([Order.find(match).select(`${SALE_FIELDS} orderStatus subtotal discountAmount returnedAmount deliveredAt createdAt shippingAddress.phone`).lean().then(withoutRefused), demoSales([partnerId], start, end)])).flat()
  );
  const orders = settings.partnerSelfCommission ? sales : sales.filter((o) => !isSelfSale(o));
  const value = (list) => (metric === 'sales' ? roundMoney(list.reduce((s, o) => s + commissionBase(o), 0)) : list.length);
  const count = async (list) => {
    const delivered = list.filter((o) => DELIVERED.includes(o.orderStatus));
    if (!settled) return { live: value(list), delivered: value(delivered) };
    const open = await withOpenReturn(delivered.map((o) => o._id));
    return { live: value(list), delivered: value(delivered), settled: value(delivered.filter((o) => isSettled(o, open))) };
  };

  if (metric === 'newCustomers') {
    const firstIds = await firstOrders(orders);
    return count(orders.filter((o) => firstIds.has(String(o._id))));
  }
  return count(orders);
};

const payAward = async (award) => {
  if (award.rewardType === 'cash' && award.value > 0) {
    const amount = roundMoney(award.value);
    const added = await addRow({ key: `award:${award._id}`, partner: award.partner, kind: 'challenge', amount, status: 'available', award: award._id, availableAt: new Date() });
    // Paid before and taken back since: the same row is brought back to its value.
    if (!added) await settleTo((await CommissionTransaction.findOne({ award: award._id }).select('_id').lean())._id, amount, 'Prize reached again');
  } else if (award.rewardType === 'points' && award.value > 0) {
    // Points buy real discounts in the store, so sample sales never earn them.
    if (await isDemoPartner(award.partner)) return;
    const { grantPoints } = await import('../../utils/loyalty.js');
    await grantPoints({ userId: award.partner, points: Math.round(award.value), kind: 'partner_challenge', note: 'Challenge prize' });
  }
};

/** A paid prize whose orders came back: take it back. Boosts and content prizes have nothing to take. */
export const reviewPaidAwards = async (partnerId, orderedAt) => {
  const awards = await ChallengeAward.find({ partner: partnerId, status: 'confirmed', rewardType: { $in: ['cash', 'points'] }, periodStart: { $lte: orderedAt }, periodEnd: { $gt: orderedAt } })
    .populate('challenge', 'metric')
    .lean();
  if (!awards.length) return;
  const settings = await getPartnerSettings();
  for (const award of awards) {
    if (!award.challenge || award.challenge.metric === 'content') continue;
    const { live } = await measure(partnerId, award.challenge.metric, award.periodStart, award.periodEnd, settings);
    if (live >= award.target) continue;
    const lost = await ChallengeAward.findOneAndUpdate({ _id: award._id, status: 'confirmed' }, { $set: { status: 'cancelled', cancelledAt: new Date() } });
    if (!lost) continue;
    if (award.rewardType === 'cash') {
      const row = await CommissionTransaction.findOne({ award: award._id }).select('_id').lean();
      if (row) await settleTo(row._id, 0, 'Prize no longer reached');
    } else if (!(await isDemoPartner(partnerId))) {
      const { grantPoints } = await import('../../utils/loyalty.js');
      await grantPoints({ userId: partnerId, points: -Math.round(award.value), kind: 'partner_challenge', note: 'Challenge prize taken back' });
    }
  }
};

/** Prizes confirmed or taken back just before the server stopped: finish the money side. Cash only. */
const finishAwards = async () => {
  const awards = await ChallengeAward.find({ rewardType: 'cash', value: { $gt: 0 }, status: { $in: ['confirmed', 'cancelled'] }, updatedAt: { $gte: new Date(Date.now() - 7 * DAY) } }).lean();
  for (const award of awards) {
    const row = await CommissionTransaction.findOne({ award: award._id }).select('_id').lean();
    if (award.status === 'confirmed' && !row) await payAward(award);
    if (award.status === 'cancelled' && row) await settleTo(row._id, 0, 'Prize no longer reached');
  }
};

const settleAward = async (award, { live, settled }) => {
  if (award.status !== 'pending') return;
  if (settled >= award.target) {
    const claimed = await ChallengeAward.findOneAndUpdate(
      { _id: award._id, status: 'pending' },
      { $set: { status: 'confirmed', confirmedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (claimed) await payAward(claimed);
  } else if (live < award.target) {
    await ChallengeAward.updateOne(
      { _id: award._id, status: 'pending' },
      { $set: { status: 'cancelled', cancelledAt: new Date() } }
    );
  }
};

/**
 * Recount every challenge of one partner (current periods + earlier periods that still have
 * pending awards). Creates, pays or cancels awards. Never throws.
 * Returns whether an award may have changed (true also when the recount failed half way).
 */
export const evaluatePartner = async (partnerId, { user = null } = {}) => {
  let changed = false;
  try {
    // `user`: the partner already read in this request (with `partner`), saves one read.
    const [partner, settings] = await Promise.all([
      user?.partner && String(user._id) === String(partnerId) ? user : User.findById(partnerId).select('partner').lean(),
      getPartnerSettings(),
    ]);
    if (!partner) return false;
    const now = new Date();

    if (isPartner(partner)) {
      const running = (await challengesFor(partner))
        .map((challenge) => ({ challenge, win: periodWindow(challenge, now) }))
        // A dated challenge that finished: only its pending awards count, below.
        .filter(({ challenge, win }) => win && win.start <= now && !(challenge.period === 'range' && win.end <= now));
      const [progresses, known] = await Promise.all([
        Promise.all(running.map(({ challenge, win }) => measure(partner._id, challenge.metric, win.start, win.end, settings))),
        running.length
          ? ChallengeAward.find({ partner: partner._id, challenge: { $in: running.map((r) => r.challenge._id) }, periodKey: { $in: running.map((r) => r.win.key) } })
              .select('challenge periodKey level target status')
              .lean()
          : [],
      ]);
      for (const [i, { challenge, win }] of running.entries()) {
        const mine = known.filter((a) => String(a.challenge) === String(challenge._id) && a.periodKey === win.key);
        for (const { index, slot, revive } of duePrizes(challenge.levels, progresses[i].live, mine)) {
          const { target, rewardType, value } = challenge.levels[index];
          // Reached again after a cancellation dropped it in the same period → back to pending.
          const back = () => ChallengeAward.updateOne({ _id: revive._id, status: 'cancelled' }, { $set: { status: 'pending', cancelledAt: null, rewardType, value } });
          let isNew = false;
          const give = async () => {
            try {
              await ChallengeAward.create({ partner: partner._id, challenge: challenge._id, periodKey: win.key, periodStart: win.start, periodEnd: win.end, level: slot, target, rewardType, value });
              isNew = true;
            } catch (error) {
              // Another request gave the same prize a moment ago.
              if (error?.code !== 11000) throw error;
            }
          };
          // Sample partners show the prize and never use a real budget.
          const free = (await isDemoPartner(partner._id)) ? { ...challenge, budget: null } : challenge;
          if (!(await givePrize(free, { rewardType, value }, revive ? back : give))) continue;
          changed = true;
          if (isNew) {
            const { announceWin } = await import('./challenges.js');
            await announceWin(partner._id, challenge, win, index);
          }
        }
      }
    }

    // Settle every pending award (current and past periods).
    const pending = await ChallengeAward.find({ partner: partnerId, status: 'pending' });
    if (!pending.length) return changed;
    const metrics = new Map(
      (await PartnerChallenge.find({ _id: { $in: pending.map((a) => a.challenge) } }).select('metric').lean()).map((c) => [String(c._id), c.metric])
    );
    const cache = new Map(); // one count per metric and period
    const counts = await Promise.all(
      pending.map((award) => {
        const metric = metrics.get(String(award.challenge));
        if (!metric) return null;
        const key = `${metric}|${+award.periodStart}|${+award.periodEnd}`;
        if (!cache.has(key)) cache.set(key, measure(partnerId, metric, award.periodStart, award.periodEnd, settings, { settled: true }));
        return cache.get(key);
      })
    );
    for (const [i, award] of pending.entries()) {
      const count = counts[i];
      if (!count) continue;
      if (count.settled >= award.target || count.live < award.target) changed = true;
      await settleAward(award, count);
    }
    return changed;
  } catch (error) {
    logger.error(`Partner challenge evaluation failed for ${partnerId}: ${error.message}`);
    return true;
  }
};

/** Every challenge of a partner with its live progress, for the partner tab / admin page. */
export const challengeBoard = async (partner, { includeHidden = false } = {}) => {
  const now = new Date();
  const [settings, challenges] = await Promise.all([getPartnerSettings(), challengesFor(partner, { includeHidden })]);
  const rows = await Promise.all(challenges.map(async (c) => {
    const win = periodWindow(c, now);
    if (!win) return null;
    const upcoming = win.start > now;
    const ended = win.end <= now;
    if (c.period === 'range' && ended && !includeHidden) return null;
    const [progress, awards] = await Promise.all([
      upcoming ? { live: 0, delivered: 0 } : measure(partner._id, c.metric, win.start, win.end, settings),
      ChallengeAward.find({ partner: partner._id, challenge: c._id, periodKey: win.key }).select('level target status rewardType value').lean(),
    ]);
    return {
      _id: c._id,
      nameAr: c.nameAr,
      nameEn: c.nameEn,
      period: c.period,
      metric: c.metric,
      audience: c.audience,
      exclusive: c.audience === 'some',
      hidden: Boolean(c.hiddenForPartner),
      levels: c.levels.map((lv, i) => ({ ...lv, award: awards.find((a) => stepOf(c.levels, a) === i) ?? null })),
      progress: progress.live,
      delivered: progress.delivered,
      startsAt: win.start,
      endsAt: win.end,
      upcoming,
      ended,
    };
  }));
  return rows.filter(Boolean);
};

// ── Balance ──

export const partnerBalance = async (partnerId) => {
  await releaseDueCommissions(partnerId);
  const id = oid(partnerId);
  const [ledger, withdrawals] = await Promise.all([
    CommissionTransaction.aggregate([
      { $match: { partner: id } },
      { $group: { _id: '$status', amount: { $sum: '$amount' }, earned: { $sum: { $cond: [{ $or: [{ $gt: ['$amount', 0] }, { $eq: ['$kind', 'reversal'] }] }, '$amount', 0] } } } },
    ]),
    WithdrawalRequest.aggregate([
      { $match: { partner: id } },
      { $group: { _id: '$status', amount: { $sum: '$amount' } } },
    ]),
  ]);
  const by = (list, key) => list.find((row) => row._id === key)?.amount ?? 0;
  const open = withdrawals.filter((w) => OPEN_WITHDRAWAL.includes(w._id)).reduce((s, w) => s + w.amount, 0);
  const paid = by(withdrawals, 'paid');
  const earned = ledger.filter((row) => row._id !== 'reversed').reduce((s, row) => s + row.earned, 0);
  return {
    pending: roundMoney(by(ledger, 'pending')),
    holding: roundMoney(by(ledger, 'holding')),
    available: roundMoney(by(ledger, 'available') - open - paid),
    inWithdrawal: roundMoney(open),
    withdrawn: roundMoney(paid),
    earned: roundMoney(earned),
  };
};

// ── Privacy ──

/** "سارة محمود" → "سا*** م." — enough to recognise a friend, not to identify a stranger. */
export const maskName = (name) => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '—';
  const [first, last] = parts;
  const head = [...first].slice(0, 2).join('');
  return `${head}***${last ? ` ${[...last][0]}.` : ''}`;
};

/** The discount a new partner's code starts with, for the public pages: the first level's when levels are on, else the shared one. */
export const programDiscount = (settings) => {
  const tier = settings.partnersHub?.tiersEnabled ? tierFor(null, settings) : null;
  return tier
    ? { type: 'percentage', value: tier.customerDiscount }
    : { type: settings.referralDiscountType, value: settings.referralDiscountValue };
};

/**
 * Keep a partner's referral coupon discount in line with their terms: their own override first,
 * then the level's customer discount (when levels are on), then the shared invite discount.
 * Someone who is not a partner may have a discount of their own too (`codeDiscount`).
 */
export const applyPartnerDiscount = async (user, settings) => {
  if (!user?.referralCoupon) return;
  const own = user.partner?.isPartner && user.partner?.discountValue != null;
  const tier = user.partner?.isPartner && settings.partnersHub?.tiersEnabled ? tierFor(user, settings) : null;
  let next;
  if (own) next = { discountType: 'percentage', discountValue: user.partner.discountValue };
  else if (tier) next = { discountType: 'percentage', discountValue: tier.customerDiscount };
  else if (!user.partner?.isPartner && user.codeDiscount != null) next = { discountType: 'percentage', discountValue: user.codeDiscount };
  else next = { discountType: settings.referralDiscountType, discountValue: settings.referralDiscountValue };
  await Coupon.updateOne({ _id: user.referralCoupon }, { $set: next });
};

/** Run the safety net for everyone: release due money and recount challenges. */
export const runPartnerMaintenance = async () => {
  const { runRiskMaintenance } = await import('./risk.js');
  await runRiskMaintenance();
  await settleOpenOrders();
  const partners = await User.find({ 'partner.isPartner': true }).select('_id').lean();
  const withPending = await ChallengeAward.distinct('partner', { status: 'pending' });
  const ids = new Set([...partners.map((p) => String(p._id)), ...withPending.map(String)]);
  for (const id of ids) await evaluatePartner(id);
  await finishAwards();
  const { finishContests } = await import('./contest.js');
  await finishContests();
  const { reviewLevels } = await import('./levels.js');
  await reviewLevels();
  const { finalizeEndedRounds } = await import('./challenges.js');
  await finalizeEndedRounds();
  const { runCampaignMaintenance } = await import('./campaigns/index.js');
  await runCampaignMaintenance();
  const { runContentMaintenance } = await import('./content/maintenance.js');
  await runContentMaintenance();
  const { runPartnerAutomation } = await import('./automation.js');
  await runPartnerAutomation();
};
