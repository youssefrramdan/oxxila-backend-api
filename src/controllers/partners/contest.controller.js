// src/controllers/partners/contest.controller.js — the best video of the month, for the team.
import asyncHandler from 'express-async-handler';
import PartnerContent from '../../models/PartnerContent.js';
import PartnerContest from '../../models/PartnerContest.js';
import { approveWinner, contestEntries, contestMonth, contestRules, contestState, contestWindow, rankEntries } from '../../services/partners/contest.js';
import { cardContext, contentCard } from '../../services/partners/content/serialize.js';
import { canDecidePayouts, canSeePartnerMoney } from '../../services/partners/permissions.js';
import { getPartnerSettings } from '../../services/partners/program.js';
import { diffFields, recordAdminActivity, saveAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';

/** @route GET /api/v1/partners/contest?month=YYYY-MM */
export const getContest = asyncHandler(async (req, res) => {
  const rules = contestRules(await getPartnerSettings());
  const win = contestWindow(contestMonth(req.query.month), rules);
  const [entries, winners] = await Promise.all([contestEntries(win), PartnerContest.find().sort({ _id: -1 }).limit(24).populate('partner', 'name').lean()]);
  // The prize is money: only for who may see partners' money.
  const prizeOf = canSeePartnerMoney(req) ? (x) => x.prize : () => undefined;
  const ranked = rankEntries(entries, rules.teamWeight);
  const ctx = await cardContext(ranked);
  const winner = winners.find((w) => w._id === win.key) ?? (await PartnerContest.findById(win.key).populate('partner', 'name').lean());
  sendResponse(res, {
    message: 'Contest',
    data: {
      month: win.key,
      startsAt: win.start,
      endsAt: win.end,
      /** off | scheduled | running | ended, from its days. */
      state: contestState(rules),
      over: win.end <= new Date(),
      settings: { ...rules, prize: prizeOf(rules) },
      canApprove: canDecidePayouts(req),
      rows: ranked.map((e) => {
        const { _id, partner, platform, url, file, postShot } = contentCard(e, ctx);
        return { _id, partner, platform, url, file, postShot, stats: e.stats, rating: e.rating, performance: e.performance, engagement: e.engagement, noStats: e.noStats, score: e.score, rank: e.rank, approvedAt: e.review.at };
      }),
      winner: winner ? { content: winner.content, partner: winner.partner?.name ?? '', prize: prizeOf(winner), score: winner.score, paidAt: winner.paidAt } : null,
      winners: winners.map((w) => ({ month: w._id, partner: w.partner?.name ?? '', prize: prizeOf(w) })),
    },
  });
});

/** @route PUT /api/v1/partners/content/:id/rating { stars: 1-5 | null } */
export const rateContent = asyncHandler(async (req, res) => {
  const { stars } = req.body;
  const c = await PartnerContent.findOneAndUpdate(
    { _id: req.params.id, status: 'approved', format: 'reel' },
    { $set: { rating: stars == null ? null : { stars, by: req.user._id, at: new Date() } } },
    { returnDocument: 'before' }
  ).lean();
  if (!c) throw new ApiError('Only an approved reel can be rated', 409, { code: 'BAD_STATE' });
  recordAdminActivity(req, { tab: 'partnerContent', action: 'update', resourceType: 'partnerContent', resourceId: c._id, resourceLabel: `${c.platform} ${c.format}`, summary: 'Rated a video for the contest', changes: diffFields({ stars: c.rating?.stars }, { stars }) });
  sendResponse(res, { message: 'Saved', data: { _id: c._id, rating: stars } });
});

/** @route POST /api/v1/partners/contest/:month/winner { content } */
export const pickWinner = asyncHandler(async (req, res) => {
  const contest = await approveWinner({
    month: req.params.month,
    contentId: req.body.content,
    by: req.user._id,
    settings: await getPartnerSettings(),
    record: (c) =>
      saveAdminActivity(req, { tab: 'partnerPayouts', action: 'create', resourceType: 'partnerContest', resourceId: c._id, resourceLabel: c._id, summary: `Approved the best video of ${c._id}: ${c.prize} EGP`, changes: { prize: { from: null, to: c.prize }, partner: { from: null, to: String(c.partner) } } }),
  });
  sendResponse(res, { statusCode: 201, message: 'Winner approved', data: { month: contest._id, prize: contest.prize } });
});

/** @route PUT /api/v1/partners/contest/settings { enabled?, prize?, teamWeight?, startDay?, endDay? } */
export const saveContestSettings = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const before = contestRules(settings);
  const days = { startDay: before.startDay, endDay: before.endDay, ...Object.fromEntries(['startDay', 'endDay'].filter((k) => req.body[k] !== undefined).map((k) => [k, req.body[k] || null])) };
  if (days.startDay && days.endDay && days.endDay < days.startDay) throw new ApiError('The last day is before the first', 400, { code: 'BAD_DAYS' });
  settings.set('partnersHub.contest.startDay', days.startDay);
  settings.set('partnersHub.contest.endDay', days.endDay);
  for (const key of ['enabled', 'prize', 'teamWeight']) if (req.body[key] !== undefined) settings.set(`partnersHub.contest.${key}`, req.body[key]);
  settings.updatedBy = req.user._id;
  await settings.save();
  const after = contestRules(settings);
  recordAdminActivity(req, { tab: 'partnerPayouts', action: 'update', resourceType: 'settings', resourceId: settings._id, resourceLabel: 'Best video contest', summary: 'Changed the best video contest', changes: diffFields(before, after) });
  sendResponse(res, { message: 'Saved', data: after });
});
