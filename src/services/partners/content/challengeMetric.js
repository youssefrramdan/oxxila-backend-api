// src/services/partners/content/challengeMetric.js
//
// Challenge metric 'content': FREE content (linked to no task) a partner had approved in the period,
// by the approval time (review.at). Required, task-linked content never counts.
import mongoose from 'mongoose';
import PartnerContent from '../../../models/PartnerContent.js';

/** Map(partnerId → count) for the given partners inside [start, end). */
export const freeApprovedCount = async (ids, start, end) => {
  const out = new Map(ids.map((id) => [String(id), 0]));
  if (!ids.length) return out;
  const rows = await PartnerContent.aggregate([
    { $match: { partner: { $in: ids.map((id) => new mongoose.Types.ObjectId(String(id))) }, status: 'approved', 'task.kind': 'none', 'review.at': { $gte: start, $lt: end } } },
    { $group: { _id: '$partner', n: { $sum: 1 } } },
  ]);
  for (const r of rows) out.set(String(r._id), r.n);
  return out;
};
