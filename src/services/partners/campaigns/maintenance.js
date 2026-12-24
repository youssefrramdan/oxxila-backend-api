// src/services/partners/campaigns/maintenance.js — the hourly campaign steps.
import logger from '../../../config/logger.js';
import CampaignEntry from '../../../models/CampaignEntry.js';
import PartnerCampaign from '../../../models/PartnerCampaign.js';
import PrBatch from '../../../models/PrBatch.js';
import PrRequest from '../../../models/PrRequest.js';
import { syncPrStock } from '../../../utils/prOrders.js';
import { getPartnerSettings } from '../program.js';
import { DAY } from '../shared.js';
import { finishBoostIfSpent } from './boost.js';
import { moveNextRequests } from './results.js';
import { checkSalesEntry } from './sales.js';

// ── Hourly ──

/** The hourly steps of phase 4. Each step is isolated: one failing does not stop the others. */
export const runCampaignMaintenance = async () => {
  const now = new Date();
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (error) {
      logger.error(`Campaign maintenance "${name}" failed: ${error.message}`);
    }
  };
  const settings = await getPartnerSettings();

  await step('close campaigns', () => PartnerCampaign.updateMany({ status: 'open', kind: { $ne: 'boost' }, applyUntil: { $ne: null, $lte: now } }, { $set: { status: 'closed' } }));
  await step('close batches', () => PrBatch.updateMany({ status: 'open', closesAt: { $ne: null, $lte: now } }, { $set: { status: 'closed', closedAt: now } }));
  await step('expire invitations', async () => {
    await CampaignEntry.updateMany({ status: 'invited', 'invite.reservedUntil': { $ne: null, $lte: now } }, { $set: { status: 'expired' } });
    await PrRequest.updateMany({ status: 'invited', 'invite.reservedUntil': { $ne: null, $lte: now } }, { $set: { status: 'expired' } });
  });
  await step('move requests', () => moveNextRequests());
  await step('sales campaigns', async () => {
    // A campaign closed by hand may still owe a reward that waits for the returns window.
    const owed = await CampaignEntry.distinct('campaign', { status: 'accepted', 'sales.reached': true });
    const running = await PartnerCampaign.find({ kind: 'sales', $or: [{ status: 'running' }, { status: 'done', _id: { $in: owed } }] });
    for (const c of running) {
      const entries = await CampaignEntry.find({ campaign: c._id, status: { $in: ['accepted', 'done'] } });
      for (const e of entries) await checkSalesEntry(e, c, settings);
      const latest = entries.reduce((m, e) => Math.max(m, +new Date(e.sales?.windowEnd ?? 0)), 0);
      // It stays open while a reached target waits for its orders' returns window.
      const waiting = entries.some((e) => e.sales?.reached && e.status !== 'done');
      if (latest <= +now && !waiting) await PartnerCampaign.updateOne({ _id: c._id, status: 'running' }, { $set: { status: 'done', doneAt: now } });
    }
  });
  await step('content campaigns', async () => {
    const running = await PartnerCampaign.find({ kind: 'content', status: 'running' });
    for (const c of running) {
      const open = await CampaignEntry.countDocuments({ campaign: c._id, status: { $in: ['accepted', 'invited'] } });
      const old = c.resultSentAt && +now - +new Date(c.resultSentAt) > 60 * DAY;
      if (!open || old) await PartnerCampaign.updateOne({ _id: c._id, status: 'running' }, { $set: { status: 'done', doneAt: now } });
    }
  });
  await step('boost campaigns', async () => {
    await PartnerCampaign.updateMany({ kind: 'boost', status: 'running', endsAt: { $ne: null, $lte: now } }, { $set: { status: 'done', doneAt: now } });
    const running = await PartnerCampaign.find({ kind: 'boost', status: 'running', 'boost.budget': { $ne: null } });
    for (const c of running) await finishBoostIfSpent(c);
  });
  await step('finish batches', async () => {
    const sent = await PrBatch.find({ status: 'sent' });
    for (const b of sent) {
      const accepted = await PrRequest.find({ batch: b._id, status: 'accepted' }).select('order receivedAt deliverBy needsAddress').lean();
      const pending = accepted.filter((r) => !(r.receivedAt && r.deliverBy && +new Date(r.deliverBy) <= +now));
      if (!pending.length) await PrBatch.updateOne({ _id: b._id, status: 'sent' }, { $set: { status: 'done', doneAt: now } });
    }
  });
  // Last: expired invitations and finished campaigns above give their units back to the store.
  await step('settle PR stock', () => syncPrStock());
};
