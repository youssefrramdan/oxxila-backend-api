// src/services/partners/budget.js
//
// How much a campaign or a challenge may promise. A budget is a limit on promises, not on payments: what a partner was
// already chosen for, or already reached, is always paid.
//
//  - Content and sales campaigns: every place may cost the full reward, so the budget has to cover all the places before
//    the campaign opens. Taking a place is then the reservation.
//  - Challenges: each prize is added up under a lock right before it is given (`challengeRoom`).
//  - Boost campaigns: the extra commission is taken from the budget in one write (campaigns/boost.js).
//
// null = no limit.
import crypto from 'node:crypto';
import ChallengeAward from '../../models/ChallengeAward.js';
import CampaignEntry from '../../models/CampaignEntry.js';
import PartnerCampaign from '../../models/PartnerCampaign.js';
import PartnerChallenge from '../../models/PartnerChallenge.js';
import ApiError from '../../utils/apiError.js';
import { realPartners } from './demo.js';
import { oid } from './shared.js';

const round = (value) => Math.round((Number(value) || 0) * 100) / 100;

// ── Pure ──

/** The most a content or sales campaign can cost: { cash, units }. */
export const campaignMax = (c) => ({
  cash: round((c.places || 0) * (c.reward?.cash || 0)),
  units: (c.places || 0) * (c.reward?.bundle ?? []).reduce((n, b) => n + (b.qty || 0), 0),
});

/** What the budget does not cover: { cash?: { need, budget }, units?: { need, budget }, places } or null when it does. */
export const overBudget = (c) => {
  if (c.kind === 'boost') return null;
  const max = campaignMax(c);
  const out = {};
  let places = c.places || 0;
  for (const key of ['cash', 'units']) {
    const budget = c.budget?.[key];
    if (budget == null || max[key] <= budget) continue;
    out[key] = { need: max[key], budget };
    places = Math.min(places, Math.floor(budget / (max[key] / c.places)));
  }
  return Object.keys(out).length ? { ...out, places } : null;
};

/** Can a prize of `value` still be promised? */
export const fits = (budget, used, value) => budget == null || round(used + value) <= budget;

/** Does the challenge have no room left for even its smallest prize of a kind it limits? */
export const isSpent = (challenge, used) =>
  ['cash', 'points'].some((type) => {
    const prizes = (challenge.levels ?? []).filter((l) => l.rewardType === type).map((l) => l.value);
    return prizes.length > 0 && !fits(challenge.budget?.[type], used[type], Math.min(...prizes));
  });

// ── Database ──

export const assertCampaignBudget = (c) => {
  const over = overBudget(c);
  if (over) throw new ApiError('The budget does not cover every place', 409, { code: 'OVER_BUDGET', details: over });
};

const LOCK_MS = 30_000;
const WAIT_MS = 10_000;
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Run `fn` alone for this campaign or challenge. A lock left behind by a crash ends by itself. */
export const withLock = async (Model, id, fn) => {
  const key = crypto.randomUUID();
  const giveUp = Date.now() + WAIT_MS;
  for (;;) {
    const now = new Date();
    const got = await Model.updateOne(
      { _id: id, $or: [{ lock: null }, { 'lock.until': { $lte: now } }] },
      { $set: { lock: { key, until: new Date(+now + LOCK_MS) } } },
      { timestamps: false }
    );
    if (got.matchedCount) break;
    if (Date.now() > giveUp || !(await Model.exists({ _id: id }))) throw new ApiError('Someone else is changing this now. Try again', 409, { code: 'BUSY' });
    await pause(40 + Math.random() * 80);
  }
  try {
    return await fn();
  } finally {
    await Model.updateOne({ _id: id, 'lock.key': key }, { $set: { lock: null } }, { timestamps: false });
  }
};

/** Entries that hold a place: chosen, invited, or marked «accepted» before the results are sent. */
export const HOLDS_PLACE = { $or: [{ status: { $in: ['accepted', 'done', 'invited'] } }, { status: 'applied', decision: 'accepted' }] };

export const placesHeld = (campaignId, except = null) => CampaignEntry.countDocuments({ campaign: campaignId, ...(except ? { _id: { $ne: except } } : {}), ...HOLDS_PLACE });

/** Choosing partners for one campaign, one request at a time, so two people never fill the same place. */
export const choosing = (campaignId, fn) => withLock(PartnerCampaign, campaignId, fn);

/** Map(challengeId → { cash, points }): prizes promised or paid to real partners. */
export const challengeSpend = async (ids) => {
  const out = new Map(ids.map((id) => [String(id), { cash: 0, points: 0 }]));
  const rows = await ChallengeAward.aggregate([
    { $match: { ...(await realPartners()), challenge: { $in: ids.map(oid) }, rewardType: { $in: ['cash', 'points'] }, status: { $ne: 'cancelled' } } },
    { $group: { _id: { c: '$challenge', type: '$rewardType' }, value: { $sum: '$value' } } },
  ]);
  for (const r of rows) out.get(String(r._id.c))[r._id.type] = round(r.value);
  return out;
};

/** The first prize a budget refuses is told to whoever decides budgets, once until the budget changes. */
const tellFull = async (challenge) => {
  // Loaded here: the notices import the program, which imports this file.
  const { notifyTeam } = await import('./content/content.js');
  await notifyTeam(`ميزانية تحدي خلصت: ${challenge.nameAr}`, [`شريك وصل لهدف تحدي «${challenge.nameAr}»، والباقي من الميزانية ما بيكفيش الجايزة، فما نزلتش.`, 'زوّد الميزانية لو عايز التحدي يكمل، أو وقّفه.'], { path: '/partners/work-review', permission: 'partnerPayouts' });
};

/**
 * Give a prize only if the challenge's budget has room. `give` runs under the lock; nothing is given when it is full.
 * Returns whether it was given.
 */
export const givePrize = async (challenge, { rewardType, value }, give) => {
  if (challenge.budget?.[rewardType] == null) {
    await give();
    return true;
  }
  return withLock(PartnerChallenge, challenge._id, async () => {
    const fresh = await PartnerChallenge.findById(challenge._id).select('budget').lean();
    const used = (await challengeSpend([challenge._id])).get(String(challenge._id));
    if (!fits(fresh?.budget?.[rewardType], used[rewardType], value)) {
      const first = await PartnerChallenge.updateOne({ _id: challenge._id, 'budget.fullAt': null }, { $set: { 'budget.fullAt': new Date() } }, { timestamps: false });
      if (first.modifiedCount) void tellFull(challenge);
      return false;
    }
    await give();
    return true;
  });
};
