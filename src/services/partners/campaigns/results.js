// src/services/partners/campaigns/results.js — sending results, paying entries, withdrawing.
import logger from '../../../config/logger.js';
import CampaignEntry from '../../../models/CampaignEntry.js';
import Order from '../../../models/Order.js';
import PartnerCampaign from '../../../models/PartnerCampaign.js';
import PrBatch from '../../../models/PrBatch.js';
import PrRequest from '../../../models/PrRequest.js';
import User from '../../../models/User.js';
import ApiError from '../../../utils/apiError.js';
import { cancelPrOrder, hasShipped } from '../../../utils/prOrders.js';
import { pickLang, same } from '../shared.js';
import { tell } from './basics.js';
import { placeEntryOrder, placeRequestOrder } from './orders.js';
import { salesWindow } from './sales.js';

// ── Results ──

const campaignParams = (c) => ({ campaignId: String(c._id), kind: c.kind, titleAr: c.titleAr, titleEn: c.titleEn });
const batchParams = (b) => ({ batchId: String(b._id), number: b.number, titleAr: b.titleAr, titleEn: b.titleEn });
export { campaignParams, batchParams };

/** Phase 5: accepted tasks get their `delivery` right away (never blocks the results). */
const giveDeliveries = async (partnerIds) => {
  try {
    const { backfillDeliveries } = await import('../content/delivery.js');
    for (const id of partnerIds) await backfillDeliveries({ partnerId: id });
  } catch (error) {
    logger.error(`Giving deliveries failed: ${error.message}`);
  }
};

/** Send every decision of a campaign at once. dryRun only counts. Throws 409 UNDECIDED. */
export const sendCampaignResults = async (campaign, { dryRun = false, by = null } = {}) => {
  const applied = await CampaignEntry.find({ campaign: campaign._id, status: 'applied' });
  const undecided = applied.filter((e) => !e.decision);
  if (undecided.length) throw new ApiError('Some applications have no decision yet', 409, { code: 'UNDECIDED', details: { count: undecided.length } });
  const accepted = applied.filter((e) => e.decision === 'accepted');
  const declined = applied.filter((e) => e.decision === 'declined');
  const hasBundle = (campaign.reward?.bundle ?? []).length > 0;
  const summary = { accepted: accepted.length, declined: declined.length, notified: applied.length, orders: 0, waitingAddress: 0 };
  if (dryRun) {
    if (hasBundle) {
      const withAddress = await User.countDocuments({ _id: { $in: accepted.map((e) => e.partner) }, 'partner.prAddress.addressLine': { $exists: true, $ne: '' } });
      summary.orders = withAddress;
      summary.waitingAddress = accepted.length - withAddress;
    }
    return summary;
  }
  const now = new Date();
  for (const entry of applied) {
    entry.resultSentAt = now;
    if (entry.decision === 'accepted') {
      entry.status = 'accepted';
      entry.acceptedAt = now;
      if (campaign.kind === 'sales') entry.sales = { value: 0, reached: false, reachedAt: null, ...salesWindow(campaign, now) };
      await entry.save();
      if (hasBundle) {
        const order = await placeEntryOrder(entry, campaign, { by });
        if (order) summary.orders += 1;
        else summary.waitingAddress += 1;
      }
    } else {
      entry.status = 'declined';
      await entry.save();
    }
    await tell(entry.partner, 'campaignResult', {
      params: { ...campaignParams(campaign), result: entry.decision, reason: entry.decision === 'declined' ? entry.reason : '' },
      mail: (l) => ({ title: pickLang(l, campaign.titleAr, campaign.titleEn), result: entry.decision, reason: entry.reason }),
    });
  }
  await PartnerCampaign.updateOne({ _id: campaign._id }, { $set: { status: 'running', resultSentAt: now } });
  await giveDeliveries(accepted.map((e) => e.partner));
  return summary;
};

/** Requests that moved on ("next") go into the next batch. Returns { moved, movedTo }. */
export const moveNextRequests = async () => {
  let moved = 0;
  let movedTo = null;
  const olds = await PrRequest.find({ status: 'next' }).lean();
  const cache = new Map();
  for (const old of olds) {
    const key = String(old.batch);
    if (!cache.has(key)) {
      const oldBatch = await PrBatch.findById(old.batch).select('number').lean();
      const target = oldBatch ? await PrBatch.findOne({ number: { $gt: oldBatch.number }, status: { $in: ['draft', 'open', 'closed'] } }).sort({ number: 1 }).lean() : null;
      cache.set(key, target);
    }
    const target = cache.get(key);
    if (!target) continue;
    if (await PrRequest.exists({ batch: target._id, partner: old.partner })) continue;
    const offered = target.products.some((l) => l.units > 0 && same(l.product, old.product));
    try {
      await PrRequest.create({
        batch: target._id,
        partner: old.partner,
        source: 'moved',
        status: 'applied',
        product: offered ? old.product : null,
        format: old.format,
        idea: old.idea,
        adsConsent: old.adsConsent,
        rating: old.rating,
        note: old.note,
        movedFrom: old.batch,
      });
      moved += 1;
      movedTo = target.number;
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
  }
  return { moved, movedTo };
};

/** Send every decision of a batch at once. dryRun only counts. Throws 409 UNDECIDED. */
export const sendBatchResults = async (batch, { dryRun = false, by = null } = {}) => {
  const applied = await PrRequest.find({ batch: batch._id, status: 'applied' });
  const undecided = applied.filter((r) => !r.decision);
  if (undecided.length) throw new ApiError('Some requests have no decision yet', 409, { code: 'UNDECIDED', details: { count: undecided.length } });
  const accepted = applied.filter((r) => r.decision === 'accepted');
  const noProduct = accepted.filter((r) => !r.product);
  if (noProduct.length) throw new ApiError('Choose a product for the accepted requests', 409, { code: 'PRODUCT_REQUIRED', details: { count: noProduct.length } });
  const next = applied.filter((r) => r.decision === 'next');
  const declined = applied.filter((r) => r.decision === 'declined');
  const summary = { accepted: accepted.length, next: next.length, declined: declined.length, orders: 0, waitingAddress: 0, movedTo: null };
  if (dryRun) {
    const withAddress = await User.countDocuments({ _id: { $in: accepted.map((r) => r.partner) }, 'partner.prAddress.addressLine': { $exists: true, $ne: '' } });
    summary.orders = withAddress;
    summary.waitingAddress = accepted.length - withAddress;
    const newer = await PrBatch.findOne({ number: { $gt: batch.number }, status: { $in: ['draft', 'open', 'closed'] } }).select('number').lean();
    summary.movedTo = next.length && newer ? newer.number : null;
    return summary;
  }
  const now = new Date();
  for (const request of applied) {
    request.resultSentAt = now;
    if (request.decision === 'accepted') {
      request.status = 'accepted';
      request.acceptedAt = now;
      await request.save();
      const order = await placeRequestOrder(request, batch, { by });
      if (order) summary.orders += 1;
      else summary.waitingAddress += 1;
    } else {
      request.status = request.decision === 'next' ? 'next' : 'declined';
      await request.save();
    }
    await tell(request.partner, 'batchResult', {
      params: { ...batchParams(batch), result: request.decision, reason: request.decision === 'declined' ? request.reason : '' },
      mail: (l) => ({ title: pickLang(l, batch.titleAr, batch.titleEn), result: request.decision, reason: request.reason }),
    });
  }
  await PrBatch.updateOne({ _id: batch._id }, { $set: { status: 'sent', sentAt: now } });
  await giveDeliveries(accepted.map((r) => r.partner));
  const { movedTo } = await moveNextRequests();
  summary.movedTo = next.length ? movedTo : null;
  return summary;
};

// ── Withdraw (campaign entry or batch request) ──

/**
 * Cancel the PR order of an entry/request that has not shipped. 409 ALREADY_SHIPPED after it left.
 * Returns nothing; the caller changes the status.
 */
export const releaseOrder = async (doc) => {
  if (!doc.order) {
    doc.needsAddress = false;
    return;
  }
  const order = await Order.findById(doc.order).select('orderStatus pr').lean();
  if (order && (await hasShipped(order))) throw new ApiError('The product already shipped', 409, { code: 'ALREADY_SHIPPED' });
  await cancelPrOrder(doc.order);
};
