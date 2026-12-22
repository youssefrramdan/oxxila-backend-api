// src/services/partners/demo.js — reading sample data next to the real one (src/scripts/partnerDemo.js writes it).
import CommissionTransaction from '../../models/CommissionTransaction.js';
import PartnerCampaign from '../../models/PartnerCampaign.js';
import PartnerDemo from '../../models/PartnerDemo.js';
import PartnerGift from '../../models/PartnerGift.js';
import { oid } from './shared.js';

/** Sample orders placed with these partners' codes inside [start, end) and not cancelled, shaped like an Order. */
export const demoSales = async (ids, start, end) => {
  const rows = await CommissionTransaction.find({ partner: { $in: ids.map(oid) }, kind: 'order', 'demo.order': { $exists: true }, status: { $ne: 'reversed' }, createdAt: { $gte: start, $lt: end } })
    .select('partner buyer base demo createdAt')
    .lean();
  return rows.map((r) => ({ _id: r.demo.order, user: r.buyer, couponOwner: r.partner, orderStatus: r.demo.orderStatus, subtotal: r.base, discountAmount: 0, createdAt: r.createdAt }));
};

/** The sample product orders of one partner, newest first (all of them, or one). */
export const demoOrdersOf = async (partnerId, orderId = null) => {
  const doc = await PartnerDemo.findOne({ partner: partnerId }).select('orders').lean();
  return (doc?.orders ?? []).filter((o) => !orderId || String(o._id) === String(orderId)).sort((a, b) => +b.createdAt - +a.createdAt);
};

/** Sample product orders by id. */
export const demoOrdersByIds = async (ids) => {
  const set = new Set(ids.map(String));
  const docs = await PartnerDemo.find({ 'orders._id': { $in: ids.map(oid) } }).select('orders').lean();
  return docs.flatMap((d) => d.orders).filter((o) => set.has(String(o._id)));
};

/** Does this product order belong to a sample campaign or gift of a sample partner? Then it must not reach the store. */
export const isDemoSource = async ({ kind, ref }, partnerId) =>
  (await isDemoPartner(partnerId)) &&
  Boolean(kind === 'campaign' ? await PartnerCampaign.exists({ _id: ref, demo: true }) : kind === 'gift' ? await PartnerGift.exists({ _id: ref, demo: true }) : false);

export const addDemoOrder = async (order) => {
  await PartnerDemo.updateOne({ partner: order.pr.partner }, { $push: { orders: order } });
  return order;
};

export const dropDemoOrder = (orderId) => PartnerDemo.updateOne({ 'orders._id': oid(orderId) }, { $pull: { orders: { _id: oid(orderId) } } });

export const isDemoPartner = async (partnerId) => Boolean(await PartnerDemo.exists({ partner: partnerId }));
