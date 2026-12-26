// src/services/partners/contest.js
//
// The best video of the month. Every approved reel of a real, active partner is in the contest of the month it was
// approved in. It can have a first and a last day: outside them it is closed by itself, and only what was approved inside
// them takes part. The team rates it from 1 to 5, the numbers of the post do the rest, and whoever approves money picks the
// winner once the month is over. The prize goes to the wallet once: the month is the key of both the record and the row.
import logger from '../../config/logger.js';
import PartnerContent from '../../models/PartnerContent.js';
import PartnerContest from '../../models/PartnerContest.js';
import User from '../../models/User.js';
import ApiError from '../../utils/apiError.js';
import { tell } from './campaigns/basics.js';
import { demoPartnerIds } from './demo.js';
import { addRow } from './ledger.js';
import { cairoMidnight, cairoParts, periodWindow, roundMoney } from './program.js';

export const MAX_RATING = 5;

export const contestRules = (settings) => ({
  enabled: Boolean(settings?.partnersHub?.contest?.enabled),
  prize: settings?.partnersHub?.contest?.prize ?? 1000,
  /** How much of the score is the team's rating, in percent; the rest is the numbers of the post. */
  teamWeight: settings?.partnersHub?.contest?.teamWeight ?? 60,
  startDay: settings?.partnersHub?.contest?.startDay ?? null,
  endDay: settings?.partnersHub?.contest?.endDay ?? null,
});

const dayStart = (day, plus = 0) => {
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1, d + plus));
  return cairoMidnight(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate());
};

/** Where the contest is now (pure): off | scheduled | running | ended. Nobody has to switch it. */
export const contestState = (rules, now = new Date()) => {
  if (!rules.enabled) return 'off';
  if (rules.startDay && now < dayStart(rules.startDay)) return 'scheduled';
  return rules.endDay && now >= dayStart(rules.endDay, 1) ? 'ended' : 'running';
};

/** The part of a month the contest ran in (pure): { key, start, end }. `start` = `end` when it did not run at all. */
export const contestWindow = (win, rules) => {
  const start = rules.startDay ? new Date(Math.max(+win.start, +dayStart(rules.startDay))) : win.start;
  const end = rules.endDay ? new Date(Math.min(+win.end, +dayStart(rules.endDay, 1))) : win.end;
  return { ...win, start, end: end < start ? start : end };
};

/** { key, start, end } of a month such as '2026-12', in Cairo time; the running month without a key. */
export const contestMonth = (key = null, now = new Date()) => {
  if (!key) return periodWindow({ period: 'month' }, now);
  const [y, m] = key.split('-').map(Number);
  return { key, start: cairoMidnight(y, m, 1), end: m === 12 ? cairoMidnight(y + 1, 1, 1) : cairoMidnight(y, m + 1, 1) };
};

/** The month before this one, as a key. */
export const lastMonth = (now = new Date()) => {
  const { y, m } = cairoParts(now);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

const engagementOf = (stats = {}) => ['likes', 'comments', 'shares', 'saves'].reduce((sum, key) => sum + (stats?.[key] ?? 0), 0);
const hasStats = (stats = {}) => ['views', 'likes', 'comments', 'shares', 'saves'].some((key) => stats?.[key] != null);

/**
 * The ranking (pure). Performance compares a post with the best of the month: half for views, half for engagement.
 * Returns the entries with { rating, performance, score, rank }, the best first; one nobody rated comes after the rated ones.
 */
export const rankEntries = (entries, teamWeight) => {
  const most = { views: Math.max(0, ...entries.map((e) => e.stats?.views ?? 0)), engagement: Math.max(0, ...entries.map((e) => engagementOf(e.stats))) };
  const share = (value, top) => (top ? value / top : 0);
  const rows = entries.map((e) => {
    const performance = 50 * share(e.stats?.views ?? 0, most.views) + 50 * share(engagementOf(e.stats), most.engagement);
    const rating = e.rating?.stars ?? null;
    const score = (teamWeight * ((rating ?? 0) / MAX_RATING) * 100 + (100 - teamWeight) * performance) / 100;
    return { ...e, rating, noStats: !hasStats(e.stats), engagement: engagementOf(e.stats), performance: roundMoney(performance), score: roundMoney(score) };
  });
  rows.sort((a, b) => Number(b.rating != null) - Number(a.rating != null) || b.score - a.score || +new Date(a.review?.at ?? 0) - +new Date(b.review?.at ?? 0));
  return rows.map((row, i) => ({ ...row, rank: i + 1 }));
};

/** The approved reels of a month. A video that already won is out. */
export const contestEntries = async ({ start, end, key }, { partner = null } = {}) => {
  const [active, samples, won] = await Promise.all([User.distinct('_id', { 'partner.isPartner': true, ...(partner ? { _id: partner } : {}) }), demoPartnerIds(), PartnerContest.distinct('content', { _id: { $ne: key } })]);
  const skip = new Set(samples.map(String));
  return PartnerContent.find({ partner: { $in: active.filter((id) => !skip.has(String(id))) }, _id: { $nin: won }, status: 'approved', format: 'reel', 'review.at': { $gte: start, $lt: end } })
    .select('partner platform url file postShot stats rating review createdAt task')
    .lean();
};

const ledgerKey = (month) => `contest:${month}`;

/** Put the prize of an approved winner in the wallet, once, and tell them. Safe to repeat. */
export const payContest = async (contest) => {
  await addRow({ key: ledgerKey(contest._id), partner: contest.partner, kind: 'bonus', amount: contest.prize, status: 'available', availableAt: new Date(), note: `جايزة أفضل فيديو — ${contest._id}`, createdBy: contest.by });
  const first = await PartnerContest.findOneAndUpdate({ _id: contest._id, paidAt: null }, { $set: { paidAt: new Date() } });
  if (first) await tell(contest.partner, 'contestWon', { params: { month: contest._id, prize: contest.prize, contentId: String(contest.content) }, mail: () => ({ month: contest._id, prize: contest.prize }) });
};

/**
 * Approve the winner of a finished month. `record` saves who did it: when it fails, nothing is approved.
 * 409: CONTEST_OFF, MONTH_OPEN, ALREADY_WON, NOT_AN_ENTRY, NOT_RATED.
 */
export const approveWinner = async ({ month, contentId, by, settings, record, now = new Date() }) => {
  const rules = contestRules(settings);
  if (!rules.enabled) throw new ApiError('The contest is off', 409, { code: 'CONTEST_OFF' });
  const win = contestWindow(contestMonth(month), rules);
  if (win.end > now) throw new ApiError('Wait until the month is over', 409, { code: 'MONTH_OPEN' });
  const ranked = rankEntries(await contestEntries(win), rules.teamWeight);
  const entry = ranked.find((e) => String(e._id) === String(contentId));
  if (!entry) throw new ApiError('This video is not in the contest of this month', 409, { code: 'NOT_AN_ENTRY' });
  if (entry.rating == null) throw new ApiError('Rate the video first', 409, { code: 'NOT_RATED' });
  let contest;
  try {
    contest = await PartnerContest.create({ _id: month, partner: entry.partner, content: entry._id, prize: rules.prize, score: entry.score, entries: ranked.length, by });
  } catch (error) {
    if (error?.code === 11000) throw new ApiError('This month already has a winner', 409, { code: 'ALREADY_WON' });
    throw error;
  }
  try {
    await record(contest);
  } catch (error) {
    await PartnerContest.deleteOne({ _id: month, paidAt: null });
    throw error;
  }
  await payContest(contest);
  return contest;
};

/** Hourly: winners whose prize did not reach the wallet because the server stopped in the middle. */
export const finishContests = async () => {
  const late = await PartnerContest.find({ paidAt: null, createdAt: { $lte: new Date(Date.now() - 60_000) } }).lean();
  for (const contest of late) await payContest(contest).catch((error) => logger.error(`Contest ${contest._id} was not paid: ${error.message}`));
};

const firstName = (name) => String(name || '').trim().split(/\s+/)[0] ?? '';

/** What a partner sees on the challenges page, or null while the contest is off. */
export const contestForPartner = async (user, settings, now = new Date()) => {
  const rules = contestRules(settings);
  if (contestState(rules, now) !== 'running') return null;
  const win = contestWindow(contestMonth(null, now), rules);
  const [mine, last] = await Promise.all([contestEntries(win, { partner: user._id }), PartnerContest.findOne({ paidAt: { $ne: null } }).sort({ _id: -1 }).populate('partner', 'name').lean()]);
  return {
    month: win.key,
    endsAt: win.end,
    prize: rules.prize,
    entries: mine.length,
    last: last ? { month: last._id, prize: last.prize, name: firstName(last.partner?.name), mine: String(last.partner?._id) === String(user._id) } : null,
  };
};

export const isMonth = (value) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value));
