// src/services/partners/campaigns/orders.js — the PR orders of an accepted entry, request or gift.
import CampaignEntry from '../../../models/CampaignEntry.js';
import PartnerCampaign from '../../../models/PartnerCampaign.js';
import PrBatch from '../../../models/PrBatch.js';
import PrRequest from '../../../models/PrRequest.js';
import { createPrOrder } from '../../../utils/prOrders.js';
import { pickLang } from '../shared.js';
import { loadProducts, productName, tell } from './basics.js';

// ── Orders of an accepted entry / request / gift ──

export const names = async (items, lang) => {
  const map = await loadProducts(items.map((i) => i.product));
  return items.map((i) => productName(map.get(String(i.product)), lang));
};

/** Create the bundle order of an accepted entry, or mark it as waiting for an address. Returns the order or null. */
export const placeEntryOrder = async (entry, campaign, { by = null, quiet = false } = {}) => {
  const bundle = campaign.reward?.bundle ?? [];
  if (!bundle.length || entry.order) return null;
  try {
    const order = await createPrOrder({ partnerId: entry.partner, items: bundle.map((b) => ({ product: b.product, qty: b.qty })), pr: { kind: 'campaign', ref: campaign._id }, by });
    entry.order = order._id;
    entry.needsAddress = false;
    await entry.save();
    return order;
  } catch (error) {
    if (error.code !== 'ADDRESS_NEEDED') throw error;
    entry.needsAddress = true;
    await entry.save();
    if (!quiet) await tell(entry.partner, 'addressNeeded', { params: { campaignId: String(campaign._id), titleAr: campaign.titleAr, titleEn: campaign.titleEn }, mail: (l) => ({ title: pickLang(l, campaign.titleAr, campaign.titleEn) }) });
    return null;
  }
};

/** Same for an accepted PR request (one unit of the chosen product). */
export const placeRequestOrder = async (request, batch, { by = null, quiet = false } = {}) => {
  if (request.order || !request.product) return null;
  try {
    const order = await createPrOrder({ partnerId: request.partner, items: [{ product: request.product, qty: 1 }], pr: { kind: 'batch', ref: batch._id }, by });
    request.order = order._id;
    request.needsAddress = false;
    await request.save();
    return order;
  } catch (error) {
    if (error.code !== 'ADDRESS_NEEDED') throw error;
    request.needsAddress = true;
    await request.save();
    if (!quiet) await tell(request.partner, 'addressNeeded', { params: { batchId: String(batch._id), number: batch.number, titleAr: batch.titleAr, titleEn: batch.titleEn }, mail: (l) => ({ title: pickLang(l, batch.titleAr, batch.titleEn) }) });
    return null;
  }
};

/** The partner saved an address: create every order that was waiting for it. Returns how many. */
export const fulfillWaiting = async (partnerId) => {
  let created = 0;
  const entries = await CampaignEntry.find({ partner: partnerId, status: 'accepted', order: null, needsAddress: true });
  for (const entry of entries) {
    const claimed = await CampaignEntry.findOneAndUpdate({ _id: entry._id, order: null, needsAddress: true }, { $set: { needsAddress: false } });
    if (!claimed) continue;
    const campaign = await PartnerCampaign.findById(entry.campaign).lean();
    entry.needsAddress = false;
    if (campaign && (await placeEntryOrder(entry, campaign, { quiet: true }))) created += 1;
  }
  const requests = await PrRequest.find({ partner: partnerId, status: 'accepted', order: null, needsAddress: true });
  for (const request of requests) {
    const claimed = await PrRequest.findOneAndUpdate({ _id: request._id, order: null, needsAddress: true }, { $set: { needsAddress: false } });
    if (!claimed) continue;
    const batch = await PrBatch.findById(request.batch).lean();
    request.needsAddress = false;
    if (batch && (await placeRequestOrder(request, batch, { quiet: true }))) created += 1;
  }
  return created;
};
