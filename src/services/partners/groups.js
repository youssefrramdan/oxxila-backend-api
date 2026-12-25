// src/services/partners/groups.js — saved groups of partners. The rules first, the lookups after.
import CommissionTransaction from '../../models/CommissionTransaction.js';
import PartnerContent from '../../models/PartnerContent.js';
import User from '../../models/User.js';
import { demoPartnerIds } from './demo.js';
import { LIVE_SALE, NET_BASE } from './ledger.js';
import { getPartnerSettings } from './program.js';
import { segmentFacts } from './segments.js';
import { DAY } from './shared.js';

const RULES = { days: 30, tiers: [], activity: 'any', salesMin: null, salesMax: null, content: 'any', joinedDays: null, followUp: false };

/** Every rule with a value, whatever was sent. */
export const cleanRules = (rules = {}) => Object.fromEntries(Object.entries(RULES).map(([key, off]) => [key, rules[key] ?? off]));

/** A group with no rule is everyone, which is not a group. */
export const hasRule = (r) => r.tiers.length > 0 || r.activity !== 'any' || r.salesMin != null || r.salesMax != null || r.content !== 'any' || r.joinedDays != null || r.followUp;

/**
 * One partner against the rules; all of them must hold.
 * `facts`: { tier, since, lastSaleAt, sales, contents, followUp }, `sales` and `contents` counted in the last `days`.
 */
export const matches = (r, facts, now = new Date()) => {
  const within = (at, days) => Boolean(at) && +now - +new Date(at) <= days * DAY;
  const activity = { any: true, selling: within(facts.lastSaleAt, r.days), sleeping: !within(facts.lastSaleAt, r.days), never: !facts.lastSaleAt };
  return (
    (!r.tiers.length || r.tiers.includes(facts.tier)) &&
    activity[r.activity] &&
    (r.salesMin == null || facts.sales >= r.salesMin) &&
    (r.salesMax == null || facts.sales <= r.salesMax) &&
    (r.content === 'any' || (r.content === 'made') === facts.contents > 0) &&
    (r.joinedDays == null || within(facts.since, r.joinedDays)) &&
    (!r.followUp || facts.followUp)
  );
};

const FIELDS = 'name email partner referralCode avatar';

/**
 * The active partners of each group ({ rules, people }), in the same order: who fits the rules, and who was added by
 * hand. A group without rules is only the second. Partners on sample data are in none.
 */
export const membersOf = async (groups, now = new Date()) => {
  if (!groups.length) return [];
  const list = groups.map((g) => ({ rules: cleanRules(g.rules), ruled: hasRule(cleanRules(g.rules)), people: new Set((g.people ?? []).map(String)) }));
  const [users, settings] = await Promise.all([User.find({ 'partner.isPartner': true, _id: { $nin: await demoPartnerIds() } }).select(FIELDS).sort({ name: 1 }), getPartnerSettings()]);
  const ids = users.map((u) => u._id);
  const windows = [...new Set(list.map((g) => g.rules.days))];
  const [facts, counted] = await Promise.all([
    segmentFacts(ids, settings.partnerPayoutDays ?? 3, now),
    Promise.all(
      windows.map(async (days) => {
        const from = new Date(+now - days * DAY);
        const [sales, contents] = await Promise.all([
          CommissionTransaction.aggregate([{ $match: { ...LIVE_SALE, partner: { $in: ids }, createdAt: { $gte: from } } }, { $group: { _id: '$partner', n: { $sum: NET_BASE } } }]),
          PartnerContent.aggregate([{ $match: { partner: { $in: ids }, createdAt: { $gte: from } } }, { $group: { _id: '$partner', n: { $sum: 1 } } }]),
        ]);
        const map = (rows) => new Map(rows.map((x) => [String(x._id), x.n]));
        return [days, { sales: map(sales), contents: map(contents) }];
      })
    ),
  ]);
  const byDays = new Map(counted);
  return list.map(({ rules, ruled, people }) =>
    users.filter((u) => {
      const id = String(u._id);
      if (people.has(id) || !ruled) return people.has(id);
      const lately = byDays.get(rules.days);
      return matches(
        rules,
        {
          tier: u.partner.tier || 'basic',
          since: u.partner.since,
          lastSaleAt: facts.lastSale.get(id) ?? null,
          sales: lately.sales.get(id) ?? 0,
          contents: lately.contents.get(id) ?? 0,
          followUp: facts.lateWithdrawal.has(id) || facts.lateContent.has(id),
        },
        now
      );
    })
  );
};
