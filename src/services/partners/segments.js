// src/services/partners/segments.js
//
// Which group of the partner list a partner belongs to. Pure rules first, the lookups after.
import CampaignEntry from '../../models/CampaignEntry.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import PrRequest from '../../models/PrRequest.js';
import WithdrawalRequest from '../../models/WithdrawalRequest.js';
import { LIVE_SALE } from './ledger.js';
import { DAY } from './shared.js';
import { OPEN_WITHDRAWAL } from './program.js';

export const SEGMENTS = ['all', 'selling', 'followUp', 'sleeping', 'suspended'];
export const SELLING_DAYS = 30;

/**
 * The groups one partner is in. Stopped partners are only "suspended". An active partner is
 * either selling or sleeping, and may also need a follow-up (a waiting payout or late content).
 */
export const segmentsOf = ({ active, lastSaleAt = null, lateWithdrawal = false, lateContent = false, now = new Date() }) => {
  if (!active) return { suspended: true, selling: false, sleeping: false, followUp: false, reasons: [] };
  const selling = Boolean(lastSaleAt) && +now - +new Date(lastSaleAt) <= SELLING_DAYS * DAY;
  const reasons = [...(lateWithdrawal ? ['withdrawal'] : []), ...(lateContent ? ['lateContent'] : [])];
  return { suspended: false, selling, sleeping: !selling, followUp: reasons.length > 0, reasons };
};

export const inSegment = (segments, segment) => segment === 'all' || Boolean(segments[segment]);

export const countSegments = (list) => {
  const counts = { all: 0, selling: 0, followUp: 0, sleeping: 0, suspended: 0 };
  for (const s of list) {
    if (!s.suspended) counts.all += 1; // "all" is the active partners; stopped ones have their own group
    for (const key of ['selling', 'followUp', 'sleeping', 'suspended']) if (s[key]) counts[key] += 1;
  }
  return counts;
};

/** The facts the rules need for these active partners. */
export const segmentFacts = async (activeIds, payoutDays = 3, now = new Date()) => {
  if (!activeIds.length) return { lastSale: new Map(), lateWithdrawal: new Set(), lateContent: new Set() };
  const [sales, withdrawals, entries, requests] = await Promise.all([
    CommissionTransaction.aggregate([
      { $match: { ...LIVE_SALE, partner: { $in: activeIds } } },
      { $group: { _id: '$partner', at: { $max: '$createdAt' } } },
    ]),
    WithdrawalRequest.distinct('partner', { partner: { $in: activeIds }, status: { $in: OPEN_WITHDRAWAL }, createdAt: { $lt: new Date(+now - payoutDays * DAY) } }),
    CampaignEntry.distinct('partner', { partner: { $in: activeIds }, 'delivery.state': 'late' }),
    PrRequest.distinct('partner', { partner: { $in: activeIds }, 'delivery.state': 'late' }),
  ]);
  return {
    lastSale: new Map(sales.map((r) => [String(r._id), r.at])),
    lateWithdrawal: new Set(withdrawals.map(String)),
    lateContent: new Set([...entries, ...requests].map(String)),
  };
};
