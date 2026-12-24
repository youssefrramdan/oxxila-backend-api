// src/services/partners/campaigns/sales.js — sales campaigns: the window, progress and the winners.
import logger from '../../../config/logger.js';
import CampaignEntry from '../../../models/CampaignEntry.js';
import CommissionTransaction from '../../../models/CommissionTransaction.js';
import Order from '../../../models/Order.js';
import PartnerCampaign from '../../../models/PartnerCampaign.js';
import { SALE_FIELDS, isSelfSale, ownerOfSale, soldBy } from '../attribution.js';
import { demoSales } from '../demo.js';
import { addRow, isSettled, settleTo, standing, withOpenReturn, withoutRefused } from '../ledger.js';
import { DELIVERED, commissionBase, getPartnerSettings, roundMoney } from '../program.js';
import { DAY } from '../shared.js';
import { tell } from './basics.js';

// ── Sales campaigns ──

export const salesWindow = (campaign, at = new Date()) => {
  let start = new Date(at);
  if (campaign.startsAt && +new Date(campaign.startsAt) > +start) start = new Date(campaign.startsAt);
  let end = new Date(+start + (campaign.sales?.days || 1) * DAY);
  if (campaign.endsAt && +new Date(campaign.endsAt) < +end) end = new Date(campaign.endsAt);
  return { windowStart: start, windowEnd: end };
};

/** { value, settled }: what was delivered, and how much of it can no longer come back (what the reward is paid on). */
const salesValue = async (partnerId, campaign, start, end, settings) => {
  const match = { pr: null, ...soldBy([partnerId]), createdAt: { $gte: start, $lt: end }, orderStatus: { $in: DELIVERED } };
  const [placed, sample] = await Promise.all([Order.find(match).select(`${SALE_FIELDS} subtotal discountAmount returnedAmount orderStatus deliveredAt`).lean().then(withoutRefused), demoSales([partnerId], start, end)]);
  const real = settings.partnerSelfCommission ? placed : placed.filter((o) => !isSelfSale(o));
  const orders = [...real, ...sample.filter((o) => DELIVERED.includes(o.orderStatus))];
  const count = (list) => roundMoney(campaign.sales.metric === 'sales' ? list.reduce((n, o) => n + commissionBase(o), 0) : list.length);
  const open = await withOpenReturn(real.map((o) => o._id));
  return { value: count(orders), settled: count(orders.filter((o) => isSettled(o, open))) };
};

/** The cash row of an entry (content approved, sales target reached). Creates it once; brings a reversed one back. */
export const payEntry = async (entry, campaign) => {
  const cash = campaign.reward?.cash ?? 0;
  let row = null;
  if (cash > 0) {
    row = await addRow({ key: `entry:${entry._id}`, partner: entry.partner, kind: 'campaign', amount: roundMoney(cash), status: 'available', availableAt: new Date(), campaign: campaign._id, entry: entry._id });
    if (!row) {
      row = await CommissionTransaction.findOne({ entry: entry._id }).lean();
      // Taken back since: pay it again. One that stands keeps what it paid, even if the campaign's reward changed.
      if (standing(row) === 'reversed') row = await settleTo(row._id, roundMoney(cash), 'Reward given again');
    }
  }
  entry.status = 'done';
  entry.doneAt = entry.doneAt ?? new Date();
  entry.award = row?._id ?? null;
  await entry.save();
  if (row) await tell(entry.partner, 'campaignPaid', { params: { campaignId: String(campaign._id), titleAr: campaign.titleAr, titleEn: campaign.titleEn, amount: cash } });
  return row;
};

/** Take back what an entry paid. */
export const unpayEntry = (entry, note) => (entry.award ? settleTo(entry.award, 0, note) : null);

/**
 * Count one accepted entry of a sales campaign. Reaching the target shows at once; the reward is paid when enough of
 * those orders are past their returns window, and taken back if the count drops below the target.
 */
export const checkSalesEntry = async (entry, campaign, settings) => {
  if (campaign.kind !== 'sales' || !entry.sales?.windowStart) return;
  const now = new Date();
  const { value, settled } = await salesValue(entry.partner, campaign, entry.sales.windowStart, entry.sales.windowEnd, settings);
  entry.sales.value = value;
  if (value >= campaign.sales.target && !entry.sales.reached) {
    entry.sales.reached = true;
    entry.sales.reachedAt = now;
  }
  if (settled >= campaign.sales.target && entry.status !== 'done') {
    await entry.save();
    await payEntry(entry, campaign);
    return;
  }
  if (value < campaign.sales.target && entry.sales.reached) {
    entry.sales.reached = false;
    entry.sales.reachedAt = null;
    entry.status = 'accepted';
    entry.doneAt = null;
    await unpayEntry(entry, 'Sales target no longer reached');
  }
  await entry.save();
};

export const recheckSalesFor = async (partnerId) => {
  try {
    const settings = await getPartnerSettings();
    const entries = await CampaignEntry.find({ partner: partnerId, status: { $in: ['accepted', 'done'] }, 'sales.windowStart': { $ne: null } });
    for (const entry of entries) {
      const campaign = await PartnerCampaign.findOne({ _id: entry.campaign, kind: 'sales', status: { $in: ['running', 'done'] } }).lean();
      if (campaign) await checkSalesEntry(entry, campaign, settings);
    }
  } catch (error) {
    logger.error(`Sales campaign recount failed for ${partnerId}: ${error.message}`);
  }
};

/** An order changed state: recount the sales campaigns of the partner whose sale it is. */
export const onOrderChanged = async (orderId) => {
  const order = await Order.findById(orderId).select(SALE_FIELDS).lean();
  const owner = ownerOfSale(order);
  if (owner) await recheckSalesFor(owner);
};
