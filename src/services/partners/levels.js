// src/services/partners/levels.js
//
// Partner levels (Basic → Diamond).
//  - Up, instantly: when the partner's delivered sales this month reach the next level's number.
//    The new rate counts from the next order (orders keep the rate they were placed with).
//  - Kept: a level is kept until the end of the month after it was earned. Reaching the number again
//    in the meantime pushes that date one month further.
//  - Down, at most one step: on that date, if last month did not reach the level's number. The
//    partner is warned a week before.
// Everything is idempotent and safe to call as often as needed; levels do nothing while the
// "levels" switch (partnersHub.tiersEnabled) is off.
import logger from '../../config/logger.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import User from '../../models/User.js';
import { NET_BASE, deliveredBetween } from './ledger.js';
import { notifyPartner } from './notify.js';
import { shownRate } from './caps.js';
import { applyPartnerDiscount, baseRateFor, getPartnerSettings, isPartner, periodWindow, planRate, roundMoney } from './program.js';
import { DAY, oid } from './shared.js';

export const WARN_DAYS = 7;


/** Tiers from the lowest number to the highest. */
export const sortedTiers = (settings) => [...(settings.partnerTiers ?? [])].sort((a, b) => a.minMonthlySales - b.minMonthlySales);

/** Calendar month (Cairo) containing `at`: { key, start, end } with `end` exclusive. */
export const monthOf = (at = new Date()) => periodWindow({ period: 'month' }, at);
/** The month before the one containing `at`. */
export const previousMonthOf = (at = new Date()) => monthOf(new Date(+monthOf(at).start - 1));
/** End (exclusive) of the month after the one containing `at`: "the end of the following month". */
export const endOfNextMonth = (at = new Date()) => monthOf(monthOf(at).end).end;

/**
 * Delivered sales (EGP, items after discounts, no shipping) of partners inside [start, end), by the
 * moment the order was delivered. Returns a Map partnerId → amount; pass `partnerIds` to limit it.
 */
export const deliveredSalesByPartner = async (start, end, partnerIds = null) => {
  const match = {
    ...deliveredBetween(start, end),
    ...(partnerIds ? { partner: { $in: partnerIds.map(oid) } } : {}),
  };
  const rows = await CommissionTransaction.aggregate([{ $match: match }, { $group: { _id: '$partner', sales: { $sum: NET_BASE } } }]);
  return new Map(rows.map((r) => [String(r._id), roundMoney(r.sales)]));
};

export const deliveredSales = async (partnerId, start, end) => (await deliveredSalesByPartner(start, end, [partnerId])).get(String(partnerId)) ?? 0;

/** Index of the partner's tier inside the sorted list (0 when the key is unknown). */
export const tierIndex = (tiers, key) => Math.max(0, tiers.findIndex((t) => t.key === (key || 'basic')));

/** Share of a level's number that counts as "close": partners on the level below at 70% or more. */
export const NEAR_SHARE = 0.7;

/**
 * For each level (after the first): how many partners on the level just below have delivered at least
 * 70% of this level's number this month, but not all of it. `partners` are { tier } and `sales` is a
 * Map partnerId → delivered sales. Returns an array in the order of `tiers` (the first is always 0).
 */
export const nearCounts = (tiers, partners, sales) =>
  tiers.map((tier, i) => {
    if (i === 0) return 0;
    const below = tiers[i - 1].key;
    const min = tier.minMonthlySales;
    return partners.filter((p) => {
      if ((p.partner?.tier || 'basic') !== below) return false;
      const got = sales.get(String(p._id)) ?? 0;
      return min > 0 && got >= min * NEAR_SHARE && got < min;
    }).length;
  });

/** The highest tier whose number `sales` reaches. */
export const tierForSales = (tiers, sales) => {
  let hit = 0;
  tiers.forEach((t, i) => {
    if (sales >= t.minMonthlySales) hit = i;
  });
  return hit;
};

const tierName = (t, locale) => (locale === 'en' ? t.nameEn : t.nameAr);

/** Write a new level on the partner (only if it is still `fromKey`), then sync the code discount. */
const moveTier = async (user, tiers, fromKey, toIndex, { at, keptUntil }) => {
  const to = tiers[toIndex];
  const done = await User.updateOne(
    { _id: user._id, 'partner.tier': fromKey },
    { $set: { 'partner.tier': to.key, 'partner.tierFrom': fromKey, 'partner.tierSince': at, 'partner.tierKeptUntil': keptUntil, 'partner.tierSeenAt': null } },
    { timestamps: false }
  );
  if (!done.modifiedCount) return false;
  const fresh = await User.findById(user._id).select('partner referralCoupon').lean();
  await applyPartnerDiscount(fresh, await getPartnerSettings());
  return true;
};

const mailTarget = async (user) => {
  const { default: PartnerApplication } = await import('../../models/PartnerApplication.js');
  const application = await PartnerApplication.findOne({ user: user._id, status: 'approved' }).sort({ createdAt: -1 }).select('email').lean();
  return application?.email || (/@oauth\./i.test(user.email) ? '' : user.email);
};

/**
 * Promote right away if this month's delivered sales reached a higher level; renew the "kept until"
 * date if they reached the current one. Never demotes. Returns { moved, tier } and never throws.
 */
export const evaluateTier = async (partnerId, { now = new Date() } = {}) => {
  try {
    const settings = await getPartnerSettings();
    if (!settings.partnersHub?.tiersEnabled) return { moved: false };
    const user = await User.findById(partnerId).select('name email partner referralCoupon');
    if (!isPartner(user)) return { moved: false };
    const tiers = sortedTiers(settings);
    if (!tiers.length) return { moved: false };

    const month = monthOf(now);
    const sales = await deliveredSales(user._id, month.start, month.end);
    const current = tierIndex(tiers, user.partner.tier);
    const reached = tierForSales(tiers, sales);
    const keepDate = endOfNextMonth(now);

    if (reached > current) {
      const fromKey = tiers[current].key;
      if (!(await moveTier(user, tiers, fromKey, reached, { at: now, keptUntil: keepDate }))) return { moved: false };
      const locale = user.partner.locale || 'ar';
      const rateAfter = baseRateFor({ partner: { ...user.partner.toObject(), tier: tiers[reached].key } }, settings);
      await notifyPartner('levelUp', {
        userId: user._id,
        to: await mailTarget(user),
        prefs: user.partner.emailPrefs,
        params: { from: fromKey, to: tiers[reached].key, rate: rateAfter },
        mail: { locale, name: user.name, tierName: tierName(tiers[reached], locale), rate: rateAfter },
      });
      return { moved: true, tier: tiers[reached].key };
    }

    // Held the current level this month (or none was ever dated): it is kept one more month.
    const keptUntil = user.partner.tierKeptUntil;
    if (current > 0 && sales >= tiers[current].minMonthlySales && (!keptUntil || +keptUntil < +keepDate)) {
      await User.updateOne({ _id: user._id }, { $set: { 'partner.tierKeptUntil': keepDate } }, { timestamps: false });
    } else if (current > 0 && !keptUntil) {
      // A level set by hand has no date yet: it is kept until the end of next month.
      await User.updateOne({ _id: user._id, 'partner.tierKeptUntil': null }, { $set: { 'partner.tierKeptUntil': keepDate } }, { timestamps: false });
    }
    return { moved: false };
  } catch (error) {
    logger.error(`Partner level evaluation failed for ${partnerId}: ${error.message}`);
    return { moved: false };
  }
};

/**
 * An admin sets a partner's level by hand. The level is kept to the end of the following month, any
 * pending warning is cleared, the code discount is re-applied, and the partner gets the level-up
 * notification only for an upgrade. The key must exist in the levels list (throws otherwise).
 * Returns { changed, upgrade, tier }.
 */
export const setTierByHand = async (userId, key, { now = new Date() } = {}) => {
  const settings = await getPartnerSettings();
  const tiers = sortedTiers(settings);
  const target = tiers.findIndex((t) => t.key === key);
  if (target < 0) return { invalid: true };
  const user = await User.findById(userId).select('name email partner referralCoupon');
  if (!isPartner(user)) return { invalid: true };
  const fromKey = user.partner.tier || 'basic';
  const current = tierIndex(tiers, fromKey);
  if (fromKey === tiers[target].key) return { changed: false, upgrade: false, tier: fromKey };

  await User.updateOne(
    { _id: user._id },
    {
      $set: {
        'partner.tier': tiers[target].key,
        'partner.tierFrom': fromKey,
        'partner.tierSince': now,
        'partner.tierKeptUntil': target > 0 ? endOfNextMonth(now) : null,
        'partner.tierWarnedFor': null,
        'partner.tierSeenAt': null,
      },
    },
    { timestamps: false }
  );
  const fresh = await User.findById(user._id).select('partner referralCoupon').lean();
  await applyPartnerDiscount(fresh, await getPartnerSettings());

  const upgrade = target > current;
  if (upgrade) {
    const locale = user.partner.locale || 'ar';
    const rateAfter = baseRateFor({ partner: { ...user.partner.toObject(), tier: tiers[target].key } }, settings);
    await notifyPartner('levelUp', {
      userId: user._id,
      to: await mailTarget(user),
      prefs: user.partner.emailPrefs,
      params: { from: fromKey, to: tiers[target].key, rate: rateAfter },
      mail: { locale, name: user.name, tierName: tierName(tiers[target], locale), rate: rateAfter },
    });
  }
  return { changed: true, upgrade, tier: tiers[target].key };
};

/**
 * Monthly review (run by the maintenance job, safe to run any time):
 *  - one step down for partners whose "kept until" has passed and whose last month did not reach
 *    their level's number;
 *  - a warning notification once, a week before that date, for partners who are not there yet.
 */
export const reviewLevels = async ({ now = new Date() } = {}) => {
  const result = { demoted: [], warned: [], renewed: 0 };
  try {
    const settings = await getPartnerSettings();
    if (!settings.partnersHub?.tiersEnabled) return result;
    const tiers = sortedTiers(settings);
    if (tiers.length < 2) return result;
    const partners = await User.find({ 'partner.isPartner': true, 'partner.tier': { $ne: tiers[0].key } }).select('name email partner referralCoupon');
    if (!partners.length) return result;

    const month = monthOf(now);
    const last = previousMonthOf(now);
    const ids = partners.map((p) => p._id);
    const [thisMonth, lastMonth] = await Promise.all([
      deliveredSalesByPartner(month.start, month.end, ids),
      deliveredSalesByPartner(last.start, last.end, ids),
    ]);

    for (const user of partners) {
      const id = String(user._id);
      const current = tierIndex(tiers, user.partner.tier);
      const keptUntil = user.partner.tierKeptUntil ? new Date(user.partner.tierKeptUntil) : null;
      const locale = user.partner.locale || 'ar';
      if (!keptUntil) {
        await User.updateOne({ _id: user._id, 'partner.tierKeptUntil': null }, { $set: { 'partner.tierKeptUntil': endOfNextMonth(now) } }, { timestamps: false });
        continue;
      }

      if (keptUntil <= now) {
        if ((lastMonth.get(id) ?? 0) >= tiers[current].minMonthlySales) {
          await User.updateOne({ _id: user._id }, { $set: { 'partner.tierKeptUntil': endOfNextMonth(now) } }, { timestamps: false });
          result.renewed += 1;
          continue;
        }
        const fromKey = tiers[current].key;
        // One step down only; the new level is kept to the end of this month, then reviewed again.
        if (await moveTier(user, tiers, fromKey, current - 1, { at: now, keptUntil: month.end })) {
          result.demoted.push({ partner: id, from: fromKey, to: tiers[current - 1].key });
          await notifyPartner('levelDown', { userId: user._id, params: { from: fromKey, to: tiers[current - 1].key } });
        }
        continue;
      }

      const warnFrom = new Date(+keptUntil - WARN_DAYS * DAY);
      const alreadyWarned = user.partner.tierWarnedFor && +user.partner.tierWarnedFor === +keptUntil;
      const sales = thisMonth.get(id) ?? 0;
      if (now >= warnFrom && !alreadyWarned && sales < tiers[current].minMonthlySales) {
        const marked = await User.updateOne(
          { _id: user._id, $or: [{ 'partner.tierWarnedFor': null }, { 'partner.tierWarnedFor': { $ne: keptUntil } }] },
          { $set: { 'partner.tierWarnedFor': keptUntil } },
          { timestamps: false }
        );
        if (!marked.modifiedCount) continue;
        const below = tiers[current - 1];
        const missing = roundMoney(tiers[current].minMonthlySales - sales);
        const rateAfter = baseRateFor({ partner: { ...user.partner.toObject(), tier: below.key } }, settings);
        await notifyPartner('levelWarn', {
          userId: user._id,
          to: await mailTarget(user),
          params: { tier: tiers[current].key, missing, until: keptUntil },
          mail: { locale, name: user.name, tierName: tierName(tiers[current], locale), nextName: tierName(below, locale), missing, until: new Date(+keptUntil - 1), rate: rateAfter },
        });
        result.warned.push(id);
      }
    }
  } catch (error) {
    logger.error(`Partner level review failed: ${error.message}`);
  }
  return result;
};

/**
 * What the partner (or admin) sees about levels: the tiers, where this partner stands, how far the
 * next one is, and the "may drop" warning (computed live, never stored).
 */
export const levelStatus = async (user, settings, { now = new Date() } = {}) => {
  const on = Boolean(settings.partnersHub?.tiersEnabled);
  const tiers = on ? sortedTiers(settings) : [];
  const month = monthOf(now);
  const sales = await deliveredSales(user._id, month.start, month.end);
  const daysLeft = Math.max(0, Math.ceil((+month.end - +now) / DAY));
  // `commissionRate` is what THIS partner earns on the level (their plan included); `levelRate` is the level's own.
  const view = (t) => ({
    key: t.key,
    nameAr: t.nameAr,
    nameEn: t.nameEn,
    minMonthlySales: t.minMonthlySales,
    commissionRate: shownRate(settings, planRate(user.partner, t.commissionRate)),
    levelRate: t.commissionRate,
    customerDiscount: user.partner?.discountValue ?? t.customerDiscount,
    levelDiscount: t.customerDiscount,
  });
  const plan = { mode: user.partner?.rateMode ?? null, bonus: user.partner?.rateBonus ?? null, rate: user.partner?.commissionRate ?? null };
  if (!on || !tiers.length) {
    return { enabled: false, tiers: [], current: null, next: null, monthSales: sales, daysLeft, monthEnd: month.end, keptUntil: null, warning: null, plan };
  }
  const idx = tierIndex(tiers, user.partner?.tier);
  const next = tiers[idx + 1] ?? null;
  const keptUntil = user.partner?.tierKeptUntil ?? null;
  let warning = null;
  if (idx > 0 && keptUntil && now >= new Date(+keptUntil - WARN_DAYS * DAY) && sales < tiers[idx].minMonthlySales) {
    const below = tiers[idx - 1];
    warning = {
      missing: roundMoney(tiers[idx].minMonthlySales - sales),
      deadline: new Date(+keptUntil - 1),
      from: view(tiers[idx]),
      to: view(below),
      rateAfter: baseRateFor({ partner: { ...(user.partner?.toObject?.() ?? user.partner), tier: below.key } }, settings),
    };
  }
  return {
    enabled: true,
    tiers: tiers.map(view),
    current: { ...view(tiers[idx]), index: idx, since: user.partner?.tierSince ?? null },
    next: next ? { ...view(next), index: idx + 1, missing: roundMoney(Math.max(0, next.minMonthlySales - sales)) } : null,
    progress: next
      ? { from: tiers[idx].minMonthlySales, to: next.minMonthlySales, value: sales, percent: Math.min(100, Math.round((Math.max(0, sales - tiers[idx].minMonthlySales) / Math.max(1, next.minMonthlySales - tiers[idx].minMonthlySales)) * 100)) }
      : { from: tiers[idx].minMonthlySales, to: null, value: sales, percent: 100 },
    monthSales: sales,
    daysLeft,
    monthEnd: month.end,
    keptUntil: idx > 0 ? keptUntil : null,
    warning,
    plan,
  };
};

/** The level's names instead of its key, for the tables of the team. */
export const withTierNames = (rows, settings) => {
  const names = new Map((settings.partnerTiers ?? []).map((t) => [t.key, { key: t.key, nameAr: t.nameAr, nameEn: t.nameEn }]));
  return rows.map((r) => ({ ...r, tier: names.get(r.tier || 'basic') ?? null }));
};
