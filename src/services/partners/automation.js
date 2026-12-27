// src/services/partners/automation.js
//
// What the program tells partners on its own: the welcome messages, the nudge after days with nothing going on, and three
// notices (first sale, commission ready, close to a challenge prize). Run every hour by the maintenance job.
//
//  - The welcome and the nudges start from the day they are switched on, so nobody gets a backlog.
//  - Each message is claimed on the partner before it is sent: running again never sends it twice.
import logger from '../../config/logger.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import PartnerChallenge from '../../models/PartnerChallenge.js';
import PartnerContent from '../../models/PartnerContent.js';
import PartnerNotification from '../../models/PartnerNotification.js';
import PartnerVisit from '../../models/PartnerVisit.js';
import User from '../../models/User.js';
import { challengeSpend, isSpent } from './budget.js';
import { CLOSE_SHARE, eligiblePartners, measureMany } from './challenges.js';
import { demoPartnerIds, isDemoPartner } from './demo.js';
import { LIVE_SALE } from './ledger.js';
import { baseRateFor, cairoParts, getPartnerSettings, periodWindow, roundMoney } from './program.js';
import { cairoDay } from './sources.js';
import { DAY, HOUR, oid } from './shared.js';
import { effectiveTabs } from './view.js';

export const WELCOME = ['welcomeEarn', 'welcomeShare', 'welcomeStart'];
export const NOTICES = ['firstSale', 'newSale', 'commissionReady', 'challengeClose'];
/** Cairo hours in which something may be sent (the first included, the last not). */
export const SEND_HOURS = { from: 11, to: 21 };
/** Welcome messages and nudges in one run; the rest wait for the next hour. */
const PER_RUN = 40;
/** Older news is not news. */
const FRESH = 3 * DAY;
const GAP = 20 * HOUR;

// ── Rules (pure) ──

/** The next welcome message for a partner, as an index of WELCOME, or null. */
export const nextWelcome = ({ since, state = {}, rules, now = new Date() }) => {
  if (!rules?.enabled || !rules.since || !since || +new Date(since) < +new Date(rules.since)) return null;
  const step = state?.welcomeStep ?? 0;
  if (step >= WELCOME.length) return null;
  if (state?.welcomeAt && +now - +new Date(state.welcomeAt) < GAP) return null;
  return +now - +new Date(since) >= rules.days[step] * DAY ? step : null;
};

const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/**
 * The nudge due after `lastDay` (the last Cairo day anything happened): 1, 2 or 3, or null. Each goes once per quiet
 * spell; a new day of work starts a new spell. After a gap only the latest one goes.
 */
export const nextNudge = ({ lastDay, state = {}, rules, today }) => {
  if (!rules?.enabled) return null;
  const quiet = daysBetween(lastDay, today);
  const step = rules.days.filter((d) => quiet >= d).length;
  const sent = state?.idleFrom === lastDay ? state.idleStep ?? 0 : 0;
  return step > sent ? step : null;
};

/** The level a partner is close to, or null: the next one, at the share the challenge page calls "close". */
export const closeLevel = (levels, live) => {
  const i = levels.findIndex((l) => live < l.target);
  return i >= 0 && live >= CLOSE_SHARE * levels[i].target ? i : null;
};

// ── Sending ──

const tell = async (...args) => (await import('./campaigns/basics.js')).tell(...args);

/** Take a step on the partner; false when another run already did. */
const claim = async (userId, filter, set) => (await User.updateOne({ _id: userId, 'partner.isPartner': true, ...filter }, { $set: set }, { timestamps: false })).modifiedCount > 0;

const lastDays = async (ids) => {
  const latest = (rows) => new Map(rows.map((r) => [String(r._id), r.at]));
  const [visits, sales, contents] = await Promise.all([
    PartnerVisit.aggregate([{ $match: { partner: { $in: ids }, demo: { $ne: true } } }, { $group: { _id: '$partner', at: { $max: '$day' } } }]),
    CommissionTransaction.aggregate([{ $match: { ...LIVE_SALE, partner: { $in: ids } } }, { $group: { _id: '$partner', at: { $max: '$createdAt' } } }]),
    PartnerContent.aggregate([{ $match: { partner: { $in: ids } } }, { $group: { _id: '$partner', at: { $max: '$createdAt' } } }]),
  ]);
  return { visits: latest(visits), sales: latest(sales), contents: latest(contents) };
};

/** Welcome messages, then nudges. A partner still being welcomed is not nudged. */
const sendSeries = async (settings, rules, now) => {
  if (!rules.welcome.enabled && !rules.idle.enabled) return;
  const users = await User.find({ 'partner.isPartner': true, _id: { $nin: await demoPartnerIds() } }).select('partner referralCode').sort({ _id: 1 });
  const { visits, sales, contents } = await lastDays(users.map((u) => u._id));
  const today = cairoDay(now);
  let left = PER_RUN;
  for (const u of users) {
    if (left <= 0) return;
    const id = String(u._id);
    const state = u.partner.automation ?? {};
    const since = u.partner.since;
    const step = nextWelcome({ since, state, rules: rules.welcome, now });
    if (step !== null) {
      const taken = await claim(u._id, step ? { 'partner.automation.welcomeStep': step } : { 'partner.automation.welcomeStep': { $in: [null, 0] } }, { 'partner.automation.welcomeStep': step + 1, 'partner.automation.welcomeAt': now });
      // «أول خطوة» is for who has not taken it yet.
      if (!taken || (WELCOME[step] === 'welcomeStart' && (visits.has(id) || sales.has(id)))) continue;
      const values = { code: u.referralCode ?? '', rate: baseRateFor(u, settings) };
      await tell(u._id, WELCOME[step], { params: values, mail: values });
      left -= 1;
      continue;
    }
    if (rules.welcome.enabled && since && since >= rules.welcome.since && (state.welcomeStep ?? 0) < WELCOME.length) continue;
    const lastDay = [cairoDay(rules.idle.since ?? now), ...[since, state.welcomeAt, sales.get(id), contents.get(id)].filter(Boolean).map((at) => cairoDay(at)), visits.get(id) ?? ''].sort().at(-1);
    const nudge = nextNudge({ lastDay, state, rules: rules.idle, today });
    if (nudge === null) continue;
    const taken = await claim(u._id, { $or: [{ 'partner.automation.idleFrom': { $ne: lastDay } }, { 'partner.automation.idleStep': { $lt: nudge } }] }, { 'partner.automation.idleFrom': lastDay, 'partner.automation.idleStep': nudge });
    if (!taken) continue;
    await tell(u._id, 'idle', { params: { step: nudge }, mail: { step: nudge, code: u.referralCode ?? '' } });
    left -= 1;
  }
};

/** The first order that came through a partner. Called when the order is placed, and again every hour. Never throws. */
export const tellFirstSale = async (partnerId, now = new Date()) => {
  try {
    const settings = await getPartnerSettings();
    if (!settings.partnersHub.automation.events.firstSale || (await isDemoPartner(partnerId))) return;
    // One under review is not a sale to celebrate yet.
    const first = await CommissionTransaction.findOne({ ...LIVE_SALE, partner: partnerId, review: { $nin: ['open', 'refused'] } }).sort({ createdAt: 1 }).select('amount createdAt').lean();
    if (!first || +now - +first.createdAt > FRESH) return;
    if (!(await User.exists({ _id: partnerId, 'partner.automation.firstSaleAt': null }))) return;
    // The sale is taken before the partner, so a run at the same moment does not tell it again as a new sale.
    const taken = await CommissionTransaction.updateOne({ _id: first._id, saleToldAt: null }, { $set: { saleToldAt: now } }, { timestamps: false });
    if (!taken.modifiedCount || !(await claim(partnerId, { 'partner.automation.firstSaleAt': null }, { 'partner.automation.firstSaleAt': now }))) return;
    await tell(partnerId, 'firstSale', { params: { amount: first.amount }, mail: { amount: first.amount } });
  } catch (error) {
    logger.error(`First sale notice failed for partner ${partnerId}: ${error.message}`);
  }
};

const firstSales = async (now) => {
  for (const id of await CommissionTransaction.distinct('partner', { ...LIVE_SALE, createdAt: { $gte: new Date(+now - FRESH) } }))
    if (await User.exists({ _id: id, 'partner.automation.firstSaleAt': null })) await tellFirstSale(id, now);
};

/** Sales the partner was not told about yet, with the commission of each. Called when an order is placed, and again every hour. Never throws. */
export const tellNewSales = async (partnerId, now = new Date()) => {
  await tellFirstSale(partnerId, now);
  try {
    const settings = await getPartnerSettings();
    if (!settings.partnersHub.automation.events.newSale || (await isDemoPartner(partnerId))) return;
    // One under review waits for the team, then the hourly run tells it.
    const rows = await CommissionTransaction.find({ ...LIVE_SALE, partner: partnerId, review: { $nin: ['open', 'refused'] }, saleToldAt: null, createdAt: { $gte: new Date(+now - FRESH) } }).select('amount base').lean();
    for (const row of rows) {
      const { modifiedCount } = await CommissionTransaction.updateOne({ _id: row._id, saleToldAt: null }, { $set: { saleToldAt: now } }, { timestamps: false });
      if (modifiedCount) await tell(partnerId, 'newSale', { params: { amount: row.amount, base: row.base ?? 0 }, mail: { amount: row.amount, base: row.base ?? 0 } });
    }
  } catch (error) {
    logger.error(`New sale notice failed for partner ${partnerId}: ${error.message}`);
  }
};

const newSales = async (now) => {
  for (const id of await CommissionTransaction.distinct('partner', { ...LIVE_SALE, saleToldAt: null, createdAt: { $gte: new Date(+now - FRESH) } })) await tellNewSales(id, now);
};

/** Commission that became available, one notice a day at most whatever the number of orders. */
const commissionReady = async (now) => {
  const recent = new Date(+now - FRESH);
  const told = await PartnerNotification.distinct('partner', { type: 'commissionReady', createdAt: { $gt: new Date(+now - GAP) } });
  const match = { kind: 'order', status: 'available', amount: { $gt: 0 }, voidedAt: null, toldAt: null, availableAt: { $gte: recent } };
  const rows = await CommissionTransaction.find({ ...match, partner: { $nin: [...told, ...(await demoPartnerIds())] } }).select('partner amount').lean();
  const byPartner = new Map();
  for (const r of rows) byPartner.set(String(r.partner), [...(byPartner.get(String(r.partner)) ?? []), r]);
  for (const [partner, list] of byPartner) {
    const ids = list.map((r) => r._id);
    // `updatedAt` stays: the ledger uses it to notice a row that changed.
    const { modifiedCount } = await CommissionTransaction.updateMany({ _id: { $in: ids }, toldAt: null }, { $set: { toldAt: now } }, { timestamps: false });
    if (modifiedCount !== ids.length) continue;
    const fixes = await CommissionTransaction.find({ reverses: { $in: ids } }).select('amount').lean();
    const amount = roundMoney([...list, ...fixes].reduce((sum, r) => sum + r.amount, 0));
    if (amount > 0) await tell(partner, 'commissionReady', { params: { amount, orders: ids.length }, mail: { amount, orders: ids.length } });
  }
};

/** Close to a prize: once for each level in each round, while there is still time and budget to win it. */
const challengeClose = async (settings, now) => {
  const challenges = await PartnerChallenge.find({ isActive: true, archivedAt: null, demo: { $ne: true } }).lean();
  if (!challenges.length) return;
  const pool = (await User.find({ 'partner.isPartner': true, _id: { $nin: await demoPartnerIds() } }).select('name partner').lean()).filter((u) => effectiveTabs(u, settings).challenges);
  const spend = await challengeSpend(challenges.map((c) => c._id));
  for (const c of challenges) {
    const win = periodWindow(c, now);
    if (!win || win.start > now || +win.end - +now < HOUR || isSpent(c, spend.get(String(c._id)))) continue;
    const users = await eligiblePartners(c, pool);
    const stats = await measureMany(users.map((u) => u._id), c.metric, win.start, win.end, settings);
    const near = [...stats].map(([id, s]) => ({ id, live: s.live, level: closeLevel(c.levels, s.live) })).filter((x) => x.level !== null);
    if (!near.length) continue;
    const told = await PartnerNotification.find({ type: 'challengeClose', partner: { $in: near.map((x) => oid(x.id)) }, 'params.challengeId': String(c._id), 'params.round': win.key }).select('partner params.level').lean();
    const done = new Set(told.map((n) => `${n.partner}|${n.params.level}`));
    for (const { id, live, level } of near) {
      if (done.has(`${id}|${level}`)) continue;
      const { target, rewardType, value } = c.levels[level];
      const facts = { metric: c.metric, missing: roundMoney(target - live), rewardType, value };
      await tell(id, 'challengeClose', {
        params: { challengeId: String(c._id), round: win.key, level, nameAr: c.nameAr, nameEn: c.nameEn, ...facts },
        // A daily challenge comes back every day: the bell only.
        mail: c.period === 'day' ? null : (locale) => ({ ...facts, challenge: locale === 'en' ? c.nameEn : c.nameAr, endsAt: win.end }),
      });
    }
  }
};

/** Everything that is due now. One part failing does not stop the others. Never throws. */
export const runPartnerAutomation = async (now = new Date()) => {
  const { h } = cairoParts(now);
  if (h < SEND_HOURS.from || h >= SEND_HOURS.to) return;
  const settings = await getPartnerSettings();
  const rules = settings.partnersHub.automation;
  const parts = [
    ['first sale', rules.events.firstSale && (() => firstSales(now))],
    ['new sales', rules.events.newSale && (() => newSales(now))],
    ['commission ready', rules.events.commissionReady && (() => commissionReady(now))],
    ['challenge close', rules.events.challengeClose && (() => challengeClose(settings, now))],
    ['welcome and nudges', () => sendSeries(settings, rules, now)],
  ];
  for (const [name, run] of parts) if (run) await run().catch((error) => logger.error(`Partner automation "${name}" failed: ${error.message}`));
};
