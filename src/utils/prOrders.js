// src/utils/prOrders.js
//
// PR orders (free products for partners) and the PR stock numbers.
//
// Stock is set aside from the store: «خصص قطع» moves units from Product.stock to PrStock.allocated.
// A PR order therefore does not take store stock, and cancelling one does not give store stock back:
// the units become `left` again by computation. Only `allocated` is stored; the rest is worked out:
//   sent     = units in PR orders that are not cancelled/returned
//   reserved = units promised and not ordered yet (batches, campaign bundles, invitations, gifts)
//   left     = allocated - sent - reserved
import mongoose from 'mongoose';
import CampaignEntry from '../models/CampaignEntry.js';
import Order from '../models/Order.js';
import PartnerCampaign from '../models/PartnerCampaign.js';
import PartnerGift from '../models/PartnerGift.js';
import PrBatch from '../models/PrBatch.js';
import PrRequest from '../models/PrRequest.js';
import PrStock from '../models/PrStock.js';
import Product from '../models/Product.js';
import Shipment from '../models/Shipment.js';
import User from '../models/User.js';
import logger from '../config/logger.js';
import ApiError from './apiError.js';

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const ACTIVE = { orderStatus: { $nin: ['cancelled', 'returned'] }, paymentStatus: { $ne: 'refunded' } };
export const SHIPPED_STATUSES = ['shipped', 'out_for_delivery', 'failed_attempt', 'delivered', 'partially_returned'];

// ── Stock numbers ──

/**
 * Numbers per product: Map(productId → { allocated, sent, reserved, left, usedBy }).
 * `products` limits the answer (by default every product with a PrStock row or any use);
 * `exclude` leaves one source's own reservation out ({ kind, ref }), so saving it can be checked.
 */
export const stockNumbers = async ({ products = null, exclude = null } = {}) => {
  const filter = products ? { $in: products.map(oid) } : null;
  const skip = (kind, ref) => exclude && exclude.kind === kind && String(exclude.ref) === String(ref);
  const rows = await PrStock.find(filter ? { product: filter } : {}).select('product allocated').lean();

  const sentRows = await Order.aggregate([
    { $match: { pr: { $ne: null }, ...ACTIVE } },
    { $unwind: '$items' },
    ...(filter ? [{ $match: { 'items.product': filter } }] : []),
    { $group: { _id: { product: '$items.product', kind: '$pr.kind', ref: '$pr.ref' }, qty: { $sum: '$items.quantity' } } },
  ]);

  // Reservations as flat lines: { product, kind, ref, qty }
  const reserved = [];
  const add = (product, kind, ref, qty) => {
    if (!product || !(qty > 0) || skip(kind, ref)) return;
    if (filter && !products.map(String).includes(String(product))) return;
    reserved.push({ product: String(product), kind, ref: String(ref), qty });
  };

  const batches = await PrBatch.find({ status: { $in: ['draft', 'open', 'closed', 'sent', 'done'] } }).select('number status products').lean();
  const sentBatchIds = batches.filter((b) => ['sent', 'done'].includes(b.status)).map((b) => b._id);
  for (const b of batches.filter((x) => ['draft', 'open', 'closed'].includes(x.status))) {
    for (const line of b.products) add(line.product, 'batch', b._id, line.units);
  }
  if (sentBatchIds.length) {
    const waiting = await PrRequest.find({ batch: { $in: sentBatchIds }, $or: [{ status: 'accepted', order: null, needsAddress: true }, { status: 'invited' }] })
      .select('batch product status invite')
      .lean();
    for (const r of waiting) add(r.status === 'invited' ? r.invite?.products?.[0] : r.product, 'batch', r.batch, 1);
  }

  const campaigns = await PartnerCampaign.find({ kind: { $in: ['content', 'sales'] }, status: { $in: ['open', 'closed', 'running'] }, 'reward.bundle.0': { $exists: true } })
    .select('status places reward')
    .lean();
  const runningIds = campaigns.filter((c) => c.status === 'running').map((c) => c._id);
  const open = campaigns.filter((c) => c.status !== 'running');
  for (const c of open) for (const line of c.reward.bundle) add(line.product, 'campaign', c._id, line.qty * (c.places || 0));
  if (runningIds.length) {
    const waiting = await CampaignEntry.aggregate([
      { $match: { campaign: { $in: runningIds }, $or: [{ status: 'accepted', order: null }, { status: 'invited' }] } },
      { $group: { _id: '$campaign', n: { $sum: 1 } } },
    ]);
    for (const w of waiting) {
      const c = campaigns.find((x) => String(x._id) === String(w._id));
      for (const line of c.reward.bundle) add(line.product, 'campaign', c._id, line.qty * w.n);
    }
  }

  const gifts = await PartnerGift.find({ status: 'waiting_address' }).select('items').lean();
  for (const g of gifts) for (const line of g.items) add(line.product, 'gift', g._id, line.qty);

  // Merge
  const out = new Map();
  const row = (id) => {
    const key = String(id);
    if (!out.has(key)) out.set(key, { allocated: 0, sent: 0, reserved: 0, left: 0, usedBy: [] });
    return out.get(key);
  };
  const use = (r, kind, ref, qty) => {
    const found = r.usedBy.find((u) => u.kind === kind && String(u.ref) === String(ref));
    if (found) found.qty += qty;
    else r.usedBy.push({ kind, ref, label: '', qty });
  };
  for (const s of rows) row(s.product).allocated = s.allocated;
  if (products) for (const id of products) row(id);
  for (const s of sentRows) {
    const r = row(s._id.product);
    r.sent += s.qty;
    use(r, s._id.kind === 'batch' ? 'batch' : s._id.kind, s._id.ref, s.qty);
  }
  for (const s of reserved) {
    const r = row(s.product);
    r.reserved += s.qty;
    use(r, s.kind, s.ref, s.qty);
  }
  // Labels
  const batchIds = new Set();
  const campaignIds = new Set();
  for (const r of out.values()) for (const u of r.usedBy) (u.kind === 'batch' ? batchIds : u.kind === 'campaign' ? campaignIds : new Set()).add(String(u.ref));
  const [batchRows, campaignRows] = await Promise.all([
    batchIds.size ? PrBatch.find({ _id: { $in: [...batchIds] } }).select('number titleAr').lean() : [],
    campaignIds.size ? PartnerCampaign.find({ _id: { $in: [...campaignIds] } }).select('titleAr').lean() : [],
  ]);
  const bn = new Map(batchRows.map((b) => [String(b._id), `قدّم بفكرة: ${b.titleAr || b.number}`]));
  const cn = new Map(campaignRows.map((c) => [String(c._id), c.titleAr]));
  for (const r of out.values()) {
    r.left = r.allocated - r.sent - r.reserved;
    for (const u of r.usedBy) u.label = u.kind === 'batch' ? bn.get(String(u.ref)) || '' : u.kind === 'campaign' ? cn.get(String(u.ref)) || '' : 'هدايا';
    r.usedBy.sort((a, b) => b.qty - a.qty);
  }
  return out;
};

/** 409 PR_STOCK_SHORT unless every { product, qty } fits in what is left (own reservation left out via `exclude`). */
export const assertPrStock = async (need, { exclude = null } = {}) => {
  const merged = new Map();
  for (const n of need) if (n.qty > 0) merged.set(String(n.product), (merged.get(String(n.product)) || 0) + n.qty);
  if (!merged.size) return;
  const numbers = await stockNumbers({ products: [...merged.keys()], exclude });
  const short = [];
  for (const [product, qty] of merged) {
    const left = numbers.get(product)?.left ?? 0;
    if (left < qty) short.push({ product, need: qty, left: Math.max(0, left) });
  }
  if (!short.length) return;
  const names = await Product.find({ _id: { $in: short.map((s) => s.product) } }).select('nameAr nameEn name').lean();
  for (const s of short) {
    const p = names.find((x) => String(x._id) === s.product);
    s.name = p?.nameAr || p?.nameEn || p?.name || '';
  }
  throw new ApiError('Not enough PR stock', 409, { code: 'PR_STOCK_SHORT', details: short });
};

// ── The order ──

const productName = (p) => p.nameEn || p.name || p.nameAr;

/**
 * The PR order of one partner: price 0, paid, confirmed, no commission, no points, no emails.
 * Throws 409 ADDRESS_NEEDED when the partner has no PR address yet.
 */
export const createPrOrder = async ({ partnerId, items, pr, by = null }) => {
  const partner = await User.findById(partnerId).select('name partner').lean();
  const address = partner?.partner?.prAddress;
  if (!address?.governorateId || !address.addressLine) throw new ApiError('The partner has no address yet', 409, { code: 'ADDRESS_NEEDED' });

  const merged = new Map();
  for (const item of items) merged.set(String(item.product), (merged.get(String(item.product)) || 0) + (item.qty || 1));
  const products = await Product.find({ _id: { $in: [...merged.keys()] } }).select('nameEn nameAr name images').lean();
  if (products.length !== merged.size) throw new ApiError('A product no longer exists', 404, { code: 'PRODUCT_GONE' });
  const orderItems = products.map((p) => ({
    product: p._id,
    name: productName(p),
    nameEn: p.nameEn || p.name || '',
    nameAr: p.nameAr || '',
    image: p.images?.[0] ?? null,
    price: 0,
    quantity: merged.get(String(p._id)),
  }));

  const { buildShippingSnapshot, fulfillCheckout } = await import('../controllers/order.controller.js');
  const { shippingAddress } = await buildShippingSnapshot({
    governorateId: address.governorateId,
    districtId: address.isOther || !address.districtId ? 'other' : address.districtId,
    addressLine: address.addressLine,
    phone: address.phone,
  });
  const snapshot = {
    userId: null,
    customerName: partner.name,
    locale: partner.partner?.locale === 'en' ? 'en' : 'ar',
    orderItems,
    shippingAddress,
    shipping: { methodName: 'Standard delivery', price: 0, quotedAt: new Date() },
    subtotal: 0,
    shippingPrice: 0,
    discountAmount: 0,
    storeCreditApplied: 0,
    totalPrice: 0,
    couponCode: null,
    couponId: null,
    ...(by ? { createdBy: by } : {}),
  };
  return fulfillCheckout(
    snapshot,
    { method: 'cod', status: 'paid', orderStatus: 'confirmed' },
    { clearCart: false, stockAlreadyTaken: true, pr: { kind: pr.kind, ref: pr.ref, partner: partnerId } }
  );
};

/** Cancel a PR order that has not shipped. Units go back to PR stock by computation. */
export const cancelPrOrder = async (orderId, reason = 'Partner withdrew') => {
  const order = await Order.findOneAndUpdate(
    { _id: orderId, pr: { $ne: null }, orderStatus: { $nin: [...SHIPPED_STATUSES, 'cancelled', 'returned'] } },
    { $set: { orderStatus: 'cancelled', cancelledAt: new Date(), cancellationReason: reason, cancelledBy: 'user', stockReturnedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (order) await Shipment.updateOne({ order: orderId, status: { $in: ['pending_assignment', 'submitted'] } }, { $set: { status: 'cancelled' } });
  return order;
};

/** Has the PR order left us? Status or a tracking number. */
export const hasShipped = async (order) => {
  if (!order) return false;
  if (SHIPPED_STATUSES.includes(order.orderStatus)) return true;
  const shipment = await Shipment.findOne({ order: order._id }).select('trackingNumber status').lean();
  return Boolean(shipment?.trackingNumber && shipment.status !== 'cancelled');
};

/** The label shown next to a PR order in the admin lists: { kind, label }. */
export const prLabels = async (orders) => {
  const withPr = orders.filter((o) => o?.pr?.kind);
  const out = new Map();
  if (!withPr.length) return out;
  const ids = (kind) => [...new Set(withPr.filter((o) => o.pr.kind === kind).map((o) => String(o.pr.ref)))];
  const [batches, campaigns] = await Promise.all([
    ids('batch').length ? PrBatch.find({ _id: { $in: ids('batch') } }).select('number titleAr').lean() : [],
    ids('campaign').length ? PartnerCampaign.find({ _id: { $in: ids('campaign') } }).select('titleAr').lean() : [],
  ]);
  for (const o of withPr) {
    const ref = String(o.pr.ref);
    let label = 'هدية';
    if (o.pr.kind === 'batch') { const b = batches.find((x) => String(x._id) === ref); label = `قدّم بفكرة: ${b?.titleAr || b?.number || ''}`.trim(); }
    if (o.pr.kind === 'campaign') label = campaigns.find((c) => String(c._id) === ref)?.titleAr || 'حملة';
    out.set(String(o._id), { kind: o.pr.kind, label });
  }
  return out;
};

/** Put the `pr: { kind, label }` badge on enriched order docs (a normal order gets pr: null). */
export const attachPrLabels = async (docs) => {
  const labels = await prLabels(docs);
  for (const doc of docs) doc.pr = labels.get(String(doc._id)) ?? null;
  return docs;
};

/** Called after any order status change: tells the partner once when their PR order ships. */
export const afterPrOrderChange = async (orderId) => {
  try {
    const order = await Order.findById(orderId).select('pr orderStatus items').lean();
    if (!order?.pr || order.pr.shippedNotifiedAt) return;
    if (!(await hasShipped(order))) return;
    const claimed = await Order.findOneAndUpdate({ _id: orderId, 'pr.shippedNotifiedAt': null }, { $set: { 'pr.shippedNotifiedAt': new Date() } });
    if (!claimed) return;
    const shipment = await Shipment.findOne({ order: orderId }).select('trackingNumber').lean();
    const { tell } = await import('../services/partners/campaigns/index.js');
    await tell(order.pr.partner, 'productShipped', {
      params: { orderId: String(orderId), trackingNo: shipment?.trackingNumber || null },
      mail: (locale) => ({ trackingNo: shipment?.trackingNumber || '', items: order.items.map((i) => (locale === 'en' ? i.nameEn || i.name : i.nameAr || i.name)) }),
    });
  } catch (error) {
    logger.error(`PR shipped notice failed for ${orderId}: ${error.message}`);
  }
};
