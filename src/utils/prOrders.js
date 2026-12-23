// src/utils/prOrders.js
//
// PR orders (free products for partners) and the PR stock numbers.
//
// Units are held from the store by themselves: opening a campaign or batch, inviting to a running
// campaign or sending a gift moves units from Product.stock to PrStock.allocated, and units nobody
// needs any more go back. `syncPrStock` does both: it makes `allocated` equal to sent + reserved.
// Orders and cancellations never touch store stock directly. Only `allocated` is stored; the rest
// is worked out:
//   sent     = units in PR orders that are not cancelled/returned
//   reserved = units promised and not ordered yet (open batches and campaigns, invitations, gifts).
//              Drafts hold nothing; a place whose order exists counts as sent, not as reserved.
//   left     = allocated - sent - reserved (0 after a sync)
import mongoose from 'mongoose';
import CampaignEntry from '../models/CampaignEntry.js';
import Order from '../models/Order.js';
import PartnerCampaign from '../models/PartnerCampaign.js';
import PartnerGift from '../models/PartnerGift.js';
import PrBatch from '../models/PrBatch.js';
import PrRequest from '../models/PrRequest.js';
import PrStock from '../models/PrStock.js';
import { syncBundles } from './bundles.js';
import Product from '../models/Product.js';
import Shipment from '../models/Shipment.js';
import User from '../models/User.js';
import logger from '../config/logger.js';
import ApiError from './apiError.js';

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const ACTIVE = { orderStatus: { $nin: ['cancelled', 'returned'] }, paymentStatus: { $ne: 'refunded' } };
export const SHIPPED_STATUSES = ['shipped', 'out_for_delivery', 'failed_attempt', 'delivered', 'partially_returned'];

// ── Stock numbers ──

/** Map(campaignId → places whose product order already exists). */
const orderedPlaces = async (campaignIds) => {
  const rows = await CampaignEntry.aggregate([
    { $match: { campaign: { $in: campaignIds }, status: { $in: ['accepted', 'done'] }, order: { $ne: null } } },
    { $group: { _id: '$campaign', n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
};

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

  const batches = await PrBatch.find({ status: { $in: ['open', 'closed', 'sent', 'done'] } }).select('number status products').lean();
  const sentBatchIds = batches.filter((b) => ['sent', 'done'].includes(b.status)).map((b) => b._id);
  const openBatches = batches.filter((b) => ['open', 'closed'].includes(b.status));
  const orderedRequests = openBatches.length
    ? await PrRequest.aggregate([
        { $match: { batch: { $in: openBatches.map((b) => b._id) }, status: { $in: ['accepted', 'done'] }, order: { $ne: null } } },
        { $group: { _id: { batch: '$batch', product: '$product' }, n: { $sum: 1 } } },
      ])
    : [];
  for (const b of openBatches) {
    for (const line of b.products) {
      const ordered = orderedRequests.find((o) => String(o._id.batch) === String(b._id) && String(o._id.product) === String(line.product))?.n ?? 0;
      add(line.product, 'batch', b._id, line.units - ordered);
    }
  }
  if (sentBatchIds.length) {
    const waiting = await PrRequest.find({ batch: { $in: sentBatchIds }, $or: [{ status: 'accepted', order: null, needsAddress: true }, { status: 'invited' }] })
      .select('batch product status invite')
      .lean();
    for (const r of waiting) add(r.status === 'invited' ? r.invite?.products?.[0] : r.product, 'batch', r.batch, 1);
  }

  // Sample campaigns and gifts (src/scripts/partnerDemo.js) hold nothing.
  const campaigns = await PartnerCampaign.find({ demo: { $ne: true }, kind: { $in: ['content', 'sales'] }, status: { $in: ['open', 'closed', 'running', 'done'] }, 'reward.bundle.0': { $exists: true } })
    .select('status places reward')
    .lean();
  const idsOf = (...statuses) => campaigns.filter((c) => statuses.includes(c.status)).map((c) => c._id);
  const open = campaigns.filter((c) => ['open', 'closed'].includes(c.status));
  const orderedEntries = open.length ? await orderedPlaces(open.map((c) => c._id)) : new Map();
  for (const c of open) {
    const places = Math.max(0, (c.places || 0) - (orderedEntries.get(String(c._id)) ?? 0));
    for (const line of c.reward.bundle) add(line.product, 'campaign', c._id, line.qty * places);
  }
  // Results sent: only the chosen partners count. A finished one still owes those who have no address yet.
  const runningIds = idsOf('running');
  const doneIds = idsOf('done');
  if (runningIds.length || doneIds.length) {
    const waiting = await CampaignEntry.aggregate([
      {
        $match: {
          $or: [
            { campaign: { $in: runningIds }, status: 'accepted', order: null },
            { campaign: { $in: runningIds }, status: 'invited' },
            { campaign: { $in: doneIds }, status: 'accepted', order: null, needsAddress: true },
          ],
        },
      },
      { $group: { _id: '$campaign', n: { $sum: 1 } } },
    ]);
    for (const w of waiting) {
      const c = campaigns.find((x) => String(x._id) === String(w._id));
      for (const line of c.reward.bundle) add(line.product, 'campaign', c._id, line.qty * w.n);
    }
  }

  const gifts = await PartnerGift.find({ status: 'waiting_address', demo: { $ne: true } }).select('items').lean();
  for (const g of gifts) for (const line of g.items) add(line.product, 'gift', g._id, line.qty);

  // Merge
  const out = new Map();
  const row = (id) => {
    const key = String(id);
    if (!out.has(key)) out.set(key, { allocated: 0, sent: 0, reserved: 0, left: 0, usedBy: [] });
    return out.get(key);
  };
  const use = (r, kind, ref, qty, field) => {
    let found = r.usedBy.find((u) => u.kind === kind && String(u.ref) === String(ref));
    if (!found) r.usedBy.push((found = { kind, ref, label: '', qty: 0, sent: 0, reserved: 0 }));
    found.qty += qty;
    found[field] += qty;
  };
  for (const s of rows) row(s.product).allocated = s.allocated;
  if (products) for (const id of products) row(id);
  for (const s of sentRows) {
    const r = row(s._id.product);
    r.sent += s.qty;
    use(r, s._id.kind === 'batch' ? 'batch' : s._id.kind, s._id.ref, s.qty, 'sent');
  }
  for (const s of reserved) {
    const r = row(s.product);
    r.reserved += s.qty;
    use(r, s.kind, s.ref, s.qty, 'reserved');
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

/**
 * The same numbers turned around: one row per campaign, batch or gift, with the products it holds or sent.
 * [{ kind, ref, held, sent, lines: [{ product, held, sent }] }], the ones still holding units first.
 */
export const stockByUse = (numbers) => {
  const out = new Map();
  for (const [product, n] of numbers) {
    for (const u of n.usedBy) {
      const key = `${u.kind}:${u.ref}`;
      if (!out.has(key)) out.set(key, { kind: u.kind, ref: String(u.ref), held: 0, sent: 0, lines: [] });
      const row = out.get(key);
      row.held += u.reserved;
      row.sent += u.sent;
      row.lines.push({ product: String(product), held: u.reserved, sent: u.sent });
    }
  }
  return [...out.values()].sort((a, b) => Number(b.held > 0) - Number(a.held > 0));
};

const throwShort = async (short) => {
  const names = await Product.find({ _id: { $in: short.map((s) => s.product) } }).select('nameAr nameEn name').lean();
  for (const s of short) {
    const p = names.find((x) => String(x._id) === s.product);
    s.name = p?.nameAr || p?.nameEn || p?.name || '';
  }
  throw new ApiError('Not enough stock in the store', 409, { code: 'PR_STOCK_SHORT', details: short });
};

/**
 * 409 PR_STOCK_SHORT unless the store can cover every { product, qty }. With `exclude`, what that
 * source already holds or sent counts as available to it (pass its full need).
 */
export const assertPrStock = async (need, { exclude = null } = {}) => {
  const merged = new Map();
  for (const n of need) if (n.qty > 0) merged.set(String(n.product), (merged.get(String(n.product)) || 0) + n.qty);
  if (!merged.size) return;
  const [numbers, stocks] = await Promise.all([
    stockNumbers({ products: [...merged.keys()], exclude }),
    Product.find({ _id: { $in: [...merged.keys()] } }).select('stock bundleItems').lean(),
  ]);
  if (stocks.some((p) => p.bundleItems?.length)) {
    throw new ApiError('Choose the products themselves: a bundle has no stock of its own to send', 400);
  }
  const short = [];
  for (const [product, qty] of merged) {
    const n = numbers.get(product);
    const ownSent = exclude ? n?.usedBy.find((u) => u.kind === exclude.kind && String(u.ref) === String(exclude.ref))?.sent ?? 0 : 0;
    const free = (stocks.find((p) => String(p._id) === product)?.stock ?? 0) + (n?.left ?? 0) + ownSent;
    if (free < qty) short.push({ product, need: qty, left: Math.max(0, free) });
  }
  if (short.length) await throwShort(short);
};

// ── Holding and returning units ──

/** How many units to move for one product: > 0 from the store, < 0 back to it. `short` = what is missing. */
export const stockMove = ({ sent, reserved, allocated, stock }) => {
  const diff = sent + reserved - allocated;
  if (diff <= 0) return { move: diff, short: 0 };
  const move = Math.min(diff, Math.max(0, stock));
  return { move, short: diff - move };
};

const MOVE_TRIES = 5;

/** Bring one product's held units in line. Returns { product, need, left } when the store is short, else null. */
const syncProduct = async (product, first, strict) => {
  let numbers = first;
  for (let i = 0; i < MOVE_TRIES; i += 1) {
    numbers ??= (await stockNumbers({ products: [product] })).get(product);
    const { allocated } = numbers;
    const need = numbers.sent + numbers.reserved - allocated;
    if (!need) return null;
    const stock = need > 0 ? (await Product.findById(product).select('stock').lean())?.stock ?? 0 : 0;
    const { move, short } = stockMove({ ...numbers, stock });
    const missing = short ? { product, need, left: Math.max(0, stock) } : null;
    if (!move || (strict && missing)) return missing;
    // Store units first, so a unit is never in both places. Both writes are conditional: a parallel
    // sync or a customer buying at the same moment makes this round start again with fresh numbers.
    if (move > 0) {
      const took = await Product.updateOne({ _id: product, stock: { $gte: move } }, { $inc: { stock: -move } });
      if (took.modifiedCount !== 1) { numbers = null; continue; }
    }
    let saved = false;
    try {
      await PrStock.updateOne({ product }, { $setOnInsert: { allocated: 0 } }, { upsert: true }).catch((e) => { if (e?.code !== 11000) throw e; });
      const done = await PrStock.updateOne(
        { product, allocated },
        { $inc: { allocated: move }, $push: { log: { $each: [{ qty: move, by: null, at: new Date(), note: move > 0 ? 'Held' : 'Returned to the store' }], $slice: -200 } } }
      );
      saved = done.modifiedCount === 1;
    } finally {
      if (!saved && move > 0) await Product.updateOne({ _id: product }, { $inc: { stock: move } });
    }
    if (saved) {
      if (move < 0) await Product.updateOne({ _id: product }, { $inc: { stock: -move } });
      await syncBundles([product]);
      return missing;
    }
    numbers = null;
  }
  logger.warn(`PR stock of ${product} kept changing; the hourly job will settle it`);
  return strict ? { product, need: 0, left: 0 } : null;
};

/**
 * Make the held units match what is sent and promised: takes what is missing from the store and gives
 * back what nobody needs. Safe to call any time, any number of times. By default every product.
 */
export const syncPrStock = async (products = null) => {
  const ids = products ? [...new Set(products.map(String))] : null;
  if (ids && !ids.length) return [];
  const numbers = await stockNumbers({ products: ids });
  const short = [];
  for (const [product, n] of numbers) {
    const missing = await syncProduct(product, n, false);
    if (missing) short.push(missing);
  }
  if (short.length) logger.warn(`PR stock short: ${short.map((s) => `${s.product} needs ${s.need}, store has ${s.left}`).join('; ')}`);
  return short;
};

/**
 * Hold units for something just saved (campaign opened, gift created...). When the store cannot cover it,
 * runs `undo`, gives everything back and throws 409 PR_STOCK_SHORT.
 */
export const holdPrStock = async (products, undo) => {
  const ids = [...new Set(products.map(String))];
  if (!ids.length) return;
  const short = [];
  try {
    const numbers = await stockNumbers({ products: ids });
    for (const id of ids) {
      const missing = await syncProduct(id, numbers.get(id), true);
      if (missing) short.push(missing);
    }
    if (short.length) await throwShort(short);
  } catch (error) {
    await undo();
    await syncPrStock(ids);
    throw error;
  }
};

/** Same as syncPrStock for places that must not fail or wait. */
export const syncPrStockSoon = () => {
  void syncPrStock().catch((error) => logger.error(`PR stock sync failed: ${error.message}`));
};

/** Express: after a partner write that may free or need units, settle the stock. */
export const settlePrStockAfter = (req, res, next) => {
  if (req.method !== 'GET' && /campaigns|batches|\/pr\/|pr-address|gifts|tasks|problem/.test(req.path)) {
    res.on('finish', () => { if (res.statusCode < 400) syncPrStockSoon(); });
  }
  next();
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

  // A sample campaign or gift: the partner sees an order on its way, the store sees nothing.
  const { addDemoOrder, isDemoSource } = await import('../services/partners/demo.js');
  if (await isDemoSource(pr, partnerId)) {
    return addDemoOrder({ _id: new mongoose.Types.ObjectId(), pr: { ...pr, partner: oid(partnerId) }, items: orderItems, orderStatus: 'confirmed', deliveredAt: null, trackingNumber: null, shippingAddress: address, createdAt: new Date() });
  }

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

/** Cancel a PR order that has not shipped. Its units go back to the store with the next sync. */
export const cancelPrOrder = async (orderId, reason = 'Partner withdrew') => {
  const order = await Order.findOneAndUpdate(
    { _id: orderId, pr: { $ne: null }, orderStatus: { $nin: [...SHIPPED_STATUSES, 'cancelled', 'returned'] } },
    { $set: { orderStatus: 'cancelled', cancelledAt: new Date(), cancellationReason: reason, cancelledBy: 'user', stockReturnedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!order) {
    const { dropDemoOrder } = await import('../services/partners/demo.js');
    await dropDemoOrder(orderId);
  }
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
    if (!order?.pr) return;
    // Cancelled or returned by hand: its units go back to the store.
    await syncPrStock(order.items.map((i) => i.product));
    if (order.pr.shippedNotifiedAt) return;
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
