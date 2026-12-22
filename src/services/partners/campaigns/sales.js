// src/services/partners/campaigns/sales.js — sales campaigns: the window, progress and the winners.
import logger from '../../../config/logger.js';
import CampaignEntry from '../../../models/CampaignEntry.js';
import CommissionTransaction from '../../../models/CommissionTransaction.js';
import Order from '../../../models/Order.js';
import PartnerCampaign from '../../../models/PartnerCampaign.js';
import { demoSales } from '../demo.js';
import { DELIVERED, commissionBase, getPartnerSettings, roundMoney } from '../program.js';
import { DAY, oid } from '../shared.js';
import { tell } from './basics.js';

// ── Sales campaigns ──

export const salesWindow = (campaign, at = new Date()) => {
  let start = new Date(at);
  if (campaign.startsAt && +new Date(campaign.startsAt) > +start) start = new Date(campaign.startsAt);
  let end = new Date(+start + (campaign.sales?.days || 1) * DAY);
  if (campaign.endsAt && +new Date(campaign.endsAt) < +end) end = new Date(campaign.endsAt);
  return { windowStart: start, windowEnd: end };
};

const salesValue = async (partnerId, campaign, start, end, settings) => {
  const match = { pr: null, couponOwner: oid(partnerId), createdAt: { $gte: start, $lt: end }, orderStatus: { $in: DELIVERED } };
  if (!settings.partnerSelfCommission) match.user = { $ne: oid(partnerId) };
  const [real, sample] = await Promise.all([Order.find(match).select('subtotal discountAmount').lean(), demoSales([partnerId], start, end)]);
  const orders = [...real, ...sample.filter((o) => DELIVERED.includes(o.orderStatus))];
  return roundMoney(campaign.sales.metric === 'sales' ? orders.reduce((n, o) => n + commissionBase(o), 0) : orders.length);
};

/** The cash row of an entry (content approved, sales target reached). Creates it once; brings a reversed one back. */
export const payEntry = async (entry, campaign) => {
  const cash = campaign.reward?.cash ?? 0;
  let row = null;
  if (cash > 0) {
    row = await CommissionTransaction.findOne({ entry: entry._id });
    if (row) {
      if (row.status === 'reversed') {
        row.status = 'available';
        row.reversedAt = null;
        row.availableAt = new Date();
        row.amount = cash;
        await row.save();
      }
    } else {
      try {
        row = await CommissionTransaction.create({ partner: entry.partner, kind: 'campaign', amount: roundMoney(cash), status: 'available', availableAt: new Date(), campaign: campaign._id, entry: entry._id });
      } catch (error) {
        if (error?.code !== 11000) throw error;
        row = await CommissionTransaction.findOne({ entry: entry._id });
      }
    }
  }
  entry.status = 'done';
  entry.doneAt = entry.doneAt ?? new Date();
  entry.award = row?._id ?? null;
  await entry.save();
  if (row) await tell(entry.partner, 'campaignPaid', { params: { campaignId: String(campaign._id), titleAr: campaign.titleAr, titleEn: campaign.titleEn, amount: cash } });
  return row;
};

/** Count one accepted entry of a sales campaign; pays when the target is reached, takes it back when it drops. */
export const checkSalesEntry = async (entry, campaign, settings) => {
  if (campaign.kind !== 'sales' || !entry.sales?.windowStart) return;
  const now = new Date();
  const value = await salesValue(entry.partner, campaign, entry.sales.windowStart, entry.sales.windowEnd, settings);
  entry.sales.value = value;
  if (value >= campaign.sales.target && !entry.sales.reached) {
    entry.sales.reached = true;
    entry.sales.reachedAt = now;
    await entry.save();
    await payEntry(entry, campaign);
    return;
  }
  if (value < campaign.sales.target && entry.sales.reached && now < entry.sales.windowEnd) {
    entry.sales.reached = false;
    entry.sales.reachedAt = null;
    entry.status = 'accepted';
    entry.doneAt = null;
    if (entry.award) await CommissionTransaction.updateOne({ _id: entry.award, status: { $ne: 'reversed' } }, { $set: { status: 'reversed', reversedAt: new Date(), note: 'Sales target no longer reached' } });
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

/** An order changed state: recount the sales campaigns of the partner whose code it used. */
export const onOrderChanged = async (orderId) => {
  const order = await Order.findById(orderId).select('couponOwner').lean();
  if (order?.couponOwner) await recheckSalesFor(order.couponOwner);
};
