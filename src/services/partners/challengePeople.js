// src/services/partners/challengePeople.js
//
// The people of a challenge for the team: the best partners over its finished rounds, who hasn't started and how likely
// they are to come back, and one partner's own story in it.
import ChallengeAward from '../../models/ChallengeAward.js';
import ChallengeRound from '../../models/ChallengeRound.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import { eligiblePartners, partnerPool } from './challenges.js';
import { realPartners } from './demo.js';
import { roundMoney } from './program.js';
import { oid } from './shared.js';

// ── Pure ──

/**
 * Everyone who joined a finished round, the best first: reached most often, then came first, then joined most often.
 * `rounds` are the newest first; `awards` are the ones that stand.
 */
export const leadersOf = (rounds, awards = []) => {
  const people = new Map();
  for (const round of rounds) {
    for (const r of round.ranking ?? []) {
      const id = String(r.partner);
      if (!people.has(id)) people.set(id, { partner: r.partner, name: r.name, code: r.code ?? null, joined: 0, reached: 0, firsts: 0, lastRound: round.periodStart, cash: 0, points: 0, boosts: 0 });
      const p = people.get(id);
      p.joined += 1;
      if (r.status === 'reached') p.reached += 1;
      if (r.rank === 1) p.firsts += 1;
    }
  }
  for (const a of awards) {
    const p = people.get(String(a.partner));
    if (!p) continue;
    if (a.rewardType === 'boost') p.boosts += 1;
    else p[a.rewardType] = roundMoney(p[a.rewardType] + a.value);
  }
  return [...people.values()]
    .sort((a, b) => b.reached - a.reached || b.firsts - a.firsts || b.joined - a.joined || String(a.name).localeCompare(String(b.name)))
    .map((p, i) => ({ ...p, rank: i + 1 }));
};

/** Who hasn't started, each in one group: joined it before, sells but never joined it, never sold. */
export const idleGroup = ({ times, sells }) => (times > 0 ? 'before' : sells ? 'sells' : 'never');

const GROUPS = ['before', 'sells', 'never'];
/** The likeliest to come back first: by group, then the latest round they joined, then how often. */
export const sortIdle = (rows) =>
  [...rows].sort(
    (a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || +new Date(b.lastRound ?? 0) - +new Date(a.lastRound ?? 0) || b.times - a.times || String(a.name).localeCompare(String(b.name))
  );

/** Amounts are only for those who may see partner money. */
export const hideEarned = ({ cash: _c, points: _p, ...row }) => row;

// ── Database ──

/** The best partners of a challenge over its finished rounds. */
export const leadersFor = async (challengeId) => {
  const rounds = await ChallengeRound.find({ challenge: challengeId, joined: { $gt: 0 } }).select('periodKey periodStart ranking.partner ranking.name ranking.code ranking.rank ranking.status').sort({ periodStart: -1 }).lean();
  if (!rounds.length) return [];
  const awards = await ChallengeAward.find({ ...(await realPartners()), challenge: challengeId, periodKey: { $in: rounds.map((r) => r.periodKey) }, status: { $ne: 'cancelled' } }).select('partner rewardType value').lean();
  return leadersOf(rounds, awards);
};

/** Of these partners, the ones who ever made a sale that stands. */
export const sellersAmong = async (ids) =>
  new Set((await CommissionTransaction.distinct('partner', { partner: { $in: ids.map(oid) }, kind: 'order', status: { $ne: 'reversed' } })).map(String));

/** Add the group, how often they joined and when last, and put the likeliest first. `leaders` from `leadersFor`. */
export const describeIdle = async (rows, leaders) => {
  if (!rows.length) return [];
  const past = new Map(leaders.map((l) => [String(l.partner), l]));
  const sellers = await sellersAmong(rows.map((r) => r.partner));
  return sortIdle(
    rows.map((r) => {
      const was = past.get(String(r.partner));
      const times = was?.joined ?? 0;
      return { ...r, group: idleGroup({ times, sells: sellers.has(String(r.partner)) }), times, lastRound: was?.lastRound ?? null };
    })
  );
};

/**
 * Who didn't join a finished round. Rounds saved before names were kept are worked out from today's partners who had
 * joined the programme by then, so they are close but not exact.
 */
export const idleOfRound = async (round, challenge) => {
  const pool = await partnerPool();
  const joined = new Set((round.ranking ?? []).map((r) => String(r.partner)));
  const saved = Array.isArray(round.idle) && round.idle.length > 0 ? new Set(round.idle.map(String)) : null;
  let users;
  if (saved) users = pool.filter((u) => saved.has(String(u._id)));
  else users = (challenge ? await eligiblePartners(challenge, pool) : pool).filter((u) => !joined.has(String(u._id)) && !(u.partner?.since && new Date(u.partner.since) >= new Date(round.periodEnd)));
  return {
    exact: Boolean(saved) || round.notStarted === 0,
    rows: round.notStarted === 0 ? [] : users.map((u) => ({ partner: u._id, name: u.name, code: u.referralCode ?? null, avatar: u.avatar || '', tier: u.partner?.tier ?? null })),
  };
};

/** One partner's last finished rounds in a challenge. */
export const roundsOfPartner = async (challengeId, partnerId, { money = false, limit = 12 } = {}) => {
  const id = oid(partnerId);
  const [rounds, awards] = await Promise.all([
    ChallengeRound.find({ challenge: challengeId, 'ranking.partner': id }).select({ periodKey: 1, periodStart: 1, periodEnd: 1, period: 1, joined: 1, ranking: { $elemMatch: { partner: id } } }).sort({ periodStart: -1 }).limit(limit).lean(),
    ChallengeAward.find({ challenge: challengeId, partner: id }).select('periodKey level rewardType value status').sort({ level: 1 }).lean(),
  ]);
  return rounds.map((r) => {
    const row = r.ranking[0];
    return {
      _id: r._id,
      start: r.periodStart,
      end: r.periodEnd,
      joined: r.joined,
      rank: row.rank,
      value: row.value,
      goal: row.goal,
      status: row.status,
      awards: awards.filter((a) => a.periodKey === r.periodKey).map((a) => ({ level: a.level, rewardType: a.rewardType, status: a.status, ...(money ? { value: a.value } : {}) })),
    };
  });
};
