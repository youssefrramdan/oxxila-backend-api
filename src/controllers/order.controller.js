// src/controllers/order.controller.js
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Cart from '../models/Cart.js';
import Coupon from '../models/Coupon.js';
import Country from '../models/Country.js';
import Governorate from '../models/Governorate.js';
import District from '../models/District.js';
import SiteSettings from '../models/SiteSettings.js';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import Shipment from '../models/Shipment.js';
import Carrier from '../models/Carrier.js';
import User from '../models/User.js';
import ReturnRequest from '../models/ReturnRequest.js';
import { returnOrderStock } from '../utils/orderStock.js';
import { attachPrLabels } from '../utils/prOrders.js';
import StoreCreditTransaction from '../models/StoreCreditTransaction.js';
import PaymentGateway from '../models/PaymentGateway.js';
import ApiError from '../utils/apiError.js';
import { normalizePhone, sanitizeContactPhone } from '../utils/phoneNumber.js';
import { recordUserPhones } from '../utils/userPhones.js';
import { RETURN_WINDOW_DAYS, getReturnWindowEnd, isWithinReturnWindow } from '../utils/returnWindow.js';
import ApiFeatures from '../utils/apiFeatures.js';
import sendResponse from '../utils/apiResponse.js';
import sendEmail from '../utils/email.js';
import orderConfirmationTemplate from '../utils/emailTemplates/orderConfirmationTemplate.js';
import adminNewOrderTemplate from '../utils/emailTemplates/adminNewOrderTemplate.js';
import logger from '../config/logger.js';
import { refreshProductOffers, resolveProductPrice } from '../utils/productOffer.js';
import { priceDiscounts } from '../utils/orderDiscounts.js';
import { attributionOf, markOrdered } from '../services/partners/attribution.js';
import { adClientOf, sendPurchase } from '../services/metaCapi.js';
import { couponSnapshot, recordOrderPoints, reconcileOrderPoints } from '../utils/loyalty.js';
import { mapBostaStateToPhase, normalizeBostaState, loadShipmentsForOrders } from './orderShipping.controller.js';
import {
  buildOrderDeliveryEstimate,
  isCommittedCarrierAssignment,
} from '../utils/orderDeliveryEstimate.js';
import {
  buildFieldChange,
  buildAuditBlock,
  enrichDocsWithAudit,
  recordAdminActivity,
  withOrderAuditPopulate,
} from '../utils/adminActivity.js';
import { buildOrderActivityLabel } from '../utils/adminActivityLabels.js';
import { runInTransaction } from '../utils/mongoTransaction.js';
import { attachBundles } from '../utils/bundles.js';
import { giveBackStock, takeStock } from '../utils/stock.js';
import { guestKey, isGuestKey } from '../utils/guestAccess.js';
import { saveOrderCosts } from '../services/productCosts.js';

// Stripe / Paymob card gateways eligible for refund flows
const CARD_PROVIDERS = new Set(['stripe', 'paymob']);
// Statuses from which the buyer may cancel their own order
const USER_CANCELLABLE_STATUSES = new Set(['pending', 'confirmed', 'processing']);
// Statuses that block admin cancel
const ADMIN_BLOCKED_CANCEL_STATUSES = new Set(['delivered', 'cancelled']);
// Default projection for paginated order lists (avoids shipping heavy item payloads)
const ORDER_LIST_SELECT =
  'user customerName shippingAddress shipping subtotal shippingPrice discountAmount totalPrice couponCode paymentMethod paymentProvider paymentStatus orderStatus deliveredAt cancelledAt cancellationReason cancelledBy createdAt updatedAt pr guest';

/** Convert major currency units to minor (cents) for payment gateways. */
export const toMinorUnits = (amount) => Math.round(amount * 100);
/** Round to 2 decimal places for money math. */
const roundMoney = (n) => Math.round(n * 100) / 100;

// ── Zone resolution ──

/** Normalize a zone/address label for fuzzy matching. */
const normalizeLabel = (value) => String(value || '').trim().toLowerCase();

/** Escape a string for safe use inside a RegExp. */
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when value looks like a Mongo ObjectId and is not the sentinel "other". */
const isValidZoneObjectId = (value) =>
  Boolean(value) && mongoose.Types.ObjectId.isValid(value) && String(value).toLowerCase() !== 'other';

/** Fuzzy equality for governorate/district name labels. */
const labelsMatch = (a, b) => {
  const left = normalizeLabel(a);
  const right = normalizeLabel(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.length > 2 && right.length > 2) {
    return left.includes(right) || right.includes(left);
  }
  return false;
};

/** Find an active governorate by name, optionally scoped to a country. */
const findGovernorateByName = async ({ governorateName, countryId, countryName }) => {
  const name = normalizeLabel(governorateName);
  if (!name) return null;

  let countryFilter = null;
  if (isValidZoneObjectId(countryId)) {
    countryFilter = countryId;
  } else if (countryName) {
    const country = await Country.findOne({
      $or: [
        { name: new RegExp(`^${escapeRegex(String(countryName).trim())}$`, 'i') },
        { code: String(countryName).trim().toUpperCase() },
      ],
    }).select('_id');
    if (country) countryFilter = country._id;
  }

  const query = { isActive: true };
  if (countryFilter) query.country = countryFilter;

  const candidates = await Governorate.find(query).select('_id name country isActive').lean();
  return (
    candidates.find((g) => labelsMatch(g.name, governorateName)) ||
    (await Governorate.find({ isActive: { $ne: false } })
      .select('_id name country isActive')
      .lean()
      .then((all) => all.find((g) => labelsMatch(g.name, governorateName)))) ||
    null
  );
};

/** Find a district under a governorate by fuzzy name match. */
const findDistrictByName = async (governorateId, districtName) => {
  if (!governorateId || !normalizeLabel(districtName)) return null;
  if (normalizeLabel(districtName) === 'other') return null;

  const districts = await District.find({ governorate: governorateId }).select('_id name governorate').lean();
  return districts.find((d) => labelsMatch(d.name, districtName)) || null;
};

/**
 * Resolve / rematch zone ObjectIds using stored names when IDs are stale after a wipe+sync.
 * @param {{ soft?: boolean }} options - soft: return unresolved instead of throwing
 */
export const resolveZoneRefs = async (
  {
    governorateId = null,
    districtId = null,
    countryId = null,
    governorateName = null,
    districtName = null,
    countryName = null,
    isOther = false,
  } = {},
  { soft = false } = {}
) => {
  const wantOther =
    isOther ||
    !districtId ||
    String(districtId).toLowerCase() === 'other' ||
    normalizeLabel(districtName) === 'other';

  let gov = isValidZoneObjectId(governorateId)
    ? await Governorate.findById(governorateId).select('_id name country isActive').lean()
    : null;

  let district = null;
  if (!wantOther && isValidZoneObjectId(districtId)) {
    district = await District.findById(districtId).select('_id name governorate').lean();
    if (district && gov && String(district.governorate) !== String(gov._id)) {
      district = null;
    }
  }

  let healed = false;

  if (!gov?.isActive) {
    gov = await findGovernorateByName({ governorateName, countryId, countryName });
    if (!gov) {
      if (soft) {
        return { ok: false, healed: false, unresolved: true, countryId: null, governorateId: null, districtId: null };
      }
      throw new ApiError(
        governorateName
          ? `Governorate "${governorateName}" could not be resolved after zone sync`
          : 'Governorate not found',
        404
      );
    }
    healed = true;
    // Old district ObjectId (if any) belonged to a different gov tree — rematch by name.
    district = null;
  }

  if (wantOther) {
    const resolvedCountryId = countryId && isValidZoneObjectId(countryId) ? countryId : gov.country;
    return {
      ok: true,
      healed,
      unresolved: false,
      countryId: resolvedCountryId,
      governorateId: gov._id,
      districtId: null,
      governorateName: gov.name,
      districtName: districtName || 'Other',
      isOther: true,
    };
  }

  if (!district) {
    district = await findDistrictByName(gov._id, districtName);
    if (!district) {
      if (soft) {
        return {
          ok: false,
          healed: true,
          unresolved: true,
          countryId: gov.country,
          governorateId: gov._id,
          districtId: null,
          governorateName: gov.name,
          districtName,
          isOther: true,
        };
      }
      throw new ApiError(
        districtName
          ? `District "${districtName}" could not be resolved in ${gov.name} after zone sync`
          : 'District not found',
        404
      );
    }
    healed = true;
  }

  return {
    ok: true,
    healed,
    unresolved: false,
    countryId: gov.country,
    governorateId: gov._id,
    districtId: district._id,
    governorateName: gov.name,
    districtName: district.name,
    isOther: false,
  };
};

/** Rematch a User.addresses entry's zone refs. Exported for userProfile.controller.js. */
export const healUserAddressEntry = async (entry, { soft = true } = {}) => {
  const resolved = await resolveZoneRefs(
    {
      governorateId: entry.governorate?.id,
      districtId: entry.isOther ? 'other' : entry.district?.id,
      governorateName: entry.governorate?.name,
      districtName: entry.district?.name,
      isOther: entry.isOther,
    },
    { soft }
  );

  if (!resolved.ok) return { healed: false, unresolved: true, entry };
  if (!resolved.healed) return { healed: false, unresolved: false, entry };

  entry.governorate = { id: resolved.governorateId, name: resolved.governorateName || entry.governorate?.name };
  entry.isOther = resolved.isOther;
  entry.district = resolved.isOther
    ? null
    : { id: resolved.districtId, name: resolved.districtName || entry.district?.name };

  return { healed: true, unresolved: false, entry };
};

/** Batch-remap User addresses, Order.shippingAddress, and ReturnRequest.pickupAddress after a zone sync. */
export const remapAllZoneRefsAfterSync = async () => {
  const stats = {
    addressesRemapped: 0,
    addressesUnresolved: 0,
    ordersRemapped: 0,
    ordersUnresolved: 0,
    returnsRemapped: 0,
    returnsUnresolved: 0,
  };

  const users = await User.find({ 'addresses.0': { $exists: true } }).select('addresses');
  for (const user of users) {
    let dirty = false;
    for (const entry of user.addresses) {
      const result = await healUserAddressEntry(entry, { soft: true });
      if (result.healed) {
        stats.addressesRemapped += 1;
        dirty = true;
      } else if (result.unresolved) {
        stats.addressesUnresolved += 1;
      }
    }
    if (dirty) await user.save();
  }

  const orders = await Order.find({}).select('shippingAddress');
  for (const order of orders) {
    const sa = order.shippingAddress;
    if (!sa) continue;
    const resolved = await resolveZoneRefs(
      {
        governorateId: sa.governorateId,
        districtId: sa.districtId,
        countryId: sa.countryId,
        governorateName: sa.governorateName,
        districtName: sa.districtName,
        countryName: sa.countryName,
        isOther: sa.isOther,
      },
      { soft: true }
    );

    if (!resolved.ok) {
      stats.ordersUnresolved += 1;
      continue;
    }
    if (!resolved.healed) continue;

    sa.countryId = resolved.countryId;
    sa.governorateId = resolved.governorateId;
    sa.districtId = resolved.districtId;
    sa.isOther = resolved.isOther;
    if (resolved.governorateName) sa.governorateName = resolved.governorateName;
    if (resolved.districtName) sa.districtName = resolved.districtName;
    await order.save();
    stats.ordersRemapped += 1;
  }

  const returns = await ReturnRequest.find({ 'pickupAddress.firstLine': { $exists: true } }).select(
    'pickupAddress'
  );
  for (const doc of returns) {
    const pa = doc.pickupAddress;
    if (!pa) continue;
    const resolved = await resolveZoneRefs(
      {
        governorateId: pa.governorateId,
        districtId: pa.districtId,
        governorateName: pa.governorateName || pa.city,
        districtName: pa.districtName,
        isOther: !pa.districtId || normalizeLabel(pa.districtName) === 'other',
      },
      { soft: true }
    );

    if (!resolved.ok) {
      stats.returnsUnresolved += 1;
      continue;
    }
    if (!resolved.healed) continue;

    pa.governorateId = resolved.governorateId;
    pa.districtId = resolved.districtId;
    if (resolved.governorateName) {
      pa.governorateName = resolved.governorateName;
      pa.city = resolved.governorateName;
    }
    if (resolved.districtName) pa.districtName = resolved.districtName;
    pa.cityId = null;
    pa.zoneId = null;
    pa.bostaDistrictId = null;
    await doc.save();
    stats.returnsRemapped += 1;
  }

  return stats;
};

// ── Shipping price resolution ──

/**
 * Resolve checkout shipping price from governorate + optional district (by id).
 * Falls back to governorate price when district is missing, "other", or not covered.
 * Exported for shipping.controller.js's public price-lookup endpoint.
 */
export const resolveShipping = async ({ governorateId, districtId }) => {
  const governorate = await Governorate.findById(governorateId);
  if (!governorate || !governorate.isActive) {
    throw new ApiError('Governorate not found', 404);
  }

  if (!districtId || districtId === 'other') {
    return { shippingPrice: governorate.shippingPrice, isOther: true };
  }

  const district = await District.findById(districtId);
  if (!district || !district.isCovered) {
    return { shippingPrice: governorate.shippingPrice, isOther: true };
  }

  return { shippingPrice: district.shippingPrice, isOther: false };
};

// ── Order status / tracking presentation ──

/** Human-readable labels for each Order.orderStatus value. */
export const ORDER_STATUS_LABELS = {
  pending: 'Order placed',
  confirmed: 'Confirmed',
  processing: 'Preparing shipment',
  shipped: 'On the way',
  out_for_delivery: 'Out for delivery',
  failed_attempt: 'Delivery attempt failed',
  returned: 'Returned',
  partially_returned: 'Partially returned',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

/** Map orderStatus to its display label. */
export const getOrderStatusLabel = (orderStatus) => ORDER_STATUS_LABELS[orderStatus] ?? orderStatus ?? 'Unknown';

/** Paid / Not paid (+ Refunded) — same on every order response. */
export const getPaymentStatusLabel = ({ paymentStatus }) => {
  if (paymentStatus === 'paid') return 'Paid';
  if (paymentStatus === 'refunded') return 'Refunded';
  return 'Not paid';
};

/** Whether paymentStatus means the order is paid. */
export const getIsPaid = (paymentStatus) => paymentStatus === 'paid';

/** Attach status/payment display fields used by all order API responses. */
export const buildOrderPresentation = (order) => ({
  orderStatusLabel: getOrderStatusLabel(order?.orderStatus),
  paymentStatusLabel: getPaymentStatusLabel(order),
  isPaid: getIsPaid(order?.paymentStatus),
  // Server-owned action flags so the storefront never re-implements these rules.
  canCancel: USER_CANCELLABLE_STATUSES.has(order?.orderStatus),
  canReturn: isWithinReturnWindow(order),
  returnWindowDays: RETURN_WINDOW_DAYS,
  returnWindowEndsAt: order?.deliveredAt ? getReturnWindowEnd(order.deliveredAt) : null,
});

/** Fixed 4-step customer tracking stepper definition. */
export const ORDER_TRACKING_STEPS = [
  { key: 'placed', label: 'Order placed', order: 1 },
  { key: 'handed_over', label: 'Picked up', order: 2 },
  { key: 'in_transit', label: 'On the way', order: 3 },
  { key: 'delivered', label: 'Delivered', order: 4 },
];

/** Map internal orderStatus onto a tracking phase key. */
const mapOrderStatusToPhase = (orderStatus) => {
  switch (orderStatus) {
    case 'pending':
    case 'confirmed':
      return 'placed';
    case 'processing':
      return 'handed_over';
    case 'shipped':
    case 'out_for_delivery':
    case 'failed_attempt':
      return 'in_transit';
    case 'returned':
      return 'cancelled';
    case 'delivered':
      return 'delivered';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'placed';
  }
};

/** Prefer carrier shipment state, else fall back to orderStatus phase. */
const resolveOrderTrackingPhase = (order, shipment) => {
  const fromBosta = shipment?.providerState ? mapBostaStateToPhase(shipment.providerState) : null;
  if (fromBosta && fromBosta !== 'cancelled') return fromBosta;
  if (shipment?.status === 'delivered') return 'delivered';
  if (['in_transit', 'out_for_delivery'].includes(shipment?.status)) return 'in_transit';
  if (shipment?.status === 'picked_up' || shipment?.status === 'submitted') return 'handed_over';
  return mapOrderStatusToPhase(order?.orderStatus);
};

/** Mark each stepper step completed / active / upcoming relative to activeKey. */
const buildTrackingStepper = (steps, activeKey) => {
  const activeOrder = steps.find((s) => s.key === activeKey)?.order ?? steps[steps.length - 1].order + 1;
  return steps.map((step) => ({
    ...step,
    status: step.order < activeOrder ? 'completed' : step.order === activeOrder ? 'active' : 'upcoming',
  }));
};

/** Build the tracking object returned on every enriched order. */
export const buildOrderTrackingPayload = (order, shipment = null) => {
  const phase = resolveOrderTrackingPhase(order, shipment);
  const steps =
    phase === 'cancelled'
      ? buildTrackingStepper(ORDER_TRACKING_STEPS, 'placed').map((s) => ({ ...s, status: 'upcoming' }))
      : buildTrackingStepper(ORDER_TRACKING_STEPS, phase === 'out_for_delivery' ? 'in_transit' : phase);

  return {
    phase,
    currentStep: phase === 'out_for_delivery' ? 'in_transit' : phase,
    steps,
    trackingNumber: shipment?.trackingNumber ?? null,
    carrierName: shipment?.carrierName ?? null,
    carrierStatusLabel: shipment?.providerStateLabel ?? null,
    carrierStatusCode: normalizeBostaState(shipment?.providerState),
  };
};

/** Aggregate item counts for lean order lists that omit the items array. */
const loadOrderItemCounts = async (orderIds) => {
  if (!orderIds?.length) return new Map();

  const rows = await Order.aggregate([
    { $match: { _id: { $in: orderIds } } },
    { $project: { itemCount: { $size: '$items' } } },
  ]);

  return new Map(rows.map((r) => [String(r._id), r.itemCount]));
};

/** Load carrier deliveryDays for committed shipment assignments. */
const loadCarrierDeliveryDaysForShipments = async (shipments) => {
  const carrierIds = [
    ...new Set(
      shipments
        .filter(isCommittedCarrierAssignment)
        .map((shipment) => String(shipment.carrier))
        .filter(Boolean)
    ),
  ];
  if (!carrierIds.length) return new Map();

  const carriers = await Carrier.find({ _id: { $in: carrierIds } }).select('deliveryDays').lean();
  return new Map(carriers.map((carrier) => [String(carrier._id), carrier.deliveryDays ?? null]));
};

/** Attach presentation, shipment summary, tracking, and delivery estimate to a single order doc. */
export const enrichOrderDocument = (order, shipment = null, itemCount = null, carrierDeliveryDays = null) => {
  const doc = order?.toObject ? order.toObject() : { ...order };
  if (itemCount != null && doc.itemCount == null) {
    doc.itemCount = itemCount;
  } else if (doc.itemCount == null && Array.isArray(doc.items)) {
    doc.itemCount = doc.items.length;
  }
  const shipmentSummary = shipment
    ? {
        carrier: shipment.carrier,
        carrierName: shipment.carrierName,
        carrierCode: shipment.carrierCode,
        carrierType: shipment.carrierType,
        trackingNumber: shipment.trackingNumber,
        externalDeliveryId: shipment.externalDeliveryId,
        status: shipment.status,
        lastError: shipment.lastError,
        providerStateLabel: shipment.providerStateLabel,
        assignedAt: shipment.assignedAt ?? null,
      }
    : null;
  return {
    ...doc,
    ...buildOrderPresentation(doc),
    shipment: shipmentSummary,
    tracking: buildOrderTrackingPayload(doc, shipment),
    delivery: buildOrderDeliveryEstimate(shipment, carrierDeliveryDays),
    audit: buildAuditBlock(doc),
  };
};

/** Enrich a list of orders with shipments + item counts in batch. */
export const enrichOrdersDocuments = async (orders) => {
  if (!orders?.length) return [];
  const needsItemCount = orders.some((o) => !Array.isArray(o.items));
  const itemCountMap = needsItemCount ? await loadOrderItemCounts(orders.map((o) => o._id)) : new Map();
  const shipmentMap = await loadShipmentsForOrders(orders);
  const carrierDeliveryDaysMap = await loadCarrierDeliveryDaysForShipments([...shipmentMap.values()]);
  const enriched = orders.map((order) => {
    const shipment = shipmentMap.get(String(order._id)) ?? null;
    const carrierDeliveryDays = shipment?.carrier
      ? (carrierDeliveryDaysMap.get(String(shipment.carrier)) ?? null)
      : null;
    return enrichOrderDocument(
      order,
      shipment,
      itemCountMap.get(String(order._id)),
      carrierDeliveryDays
    );
  });
  return enrichDocsWithAudit(enriched);
};

// ── Checkout inputs: cart subtotal, store credit ──

/** Exported for cart.controller.js — sum of cart line totals. */
export const getCartSubtotal = (cart) => cart.items.reduce((sum, item) => sum + item.price * item.quantity, 0);

/** Current store-credit balance for a user (optional mongoose session). */
export const getStoreCreditBalance = async (userId, session = null) => {
  const user = await User.findById(userId).select('storeCreditBalance').session(session ?? null).lean();
  return roundMoney(user?.storeCreditBalance ?? 0);
};

/** Cap store credit applied at the payable amount. */
export const computeStoreCreditApplied = (balance, payable) => {
  const roundedBalance = roundMoney(balance);
  const roundedPayable = roundMoney(Math.max(0, payable));
  if (roundedBalance <= 0 || roundedPayable <= 0) {
    return { storeCreditApplied: 0, payableAfterCredit: roundedPayable };
  }
  const storeCreditApplied = roundMoney(Math.min(roundedBalance, roundedPayable));
  return { storeCreditApplied, payableAfterCredit: roundMoney(roundedPayable - storeCreditApplied) };
};

/** Debit store credit and write a StoreCreditTransaction inside a session. */
export const redeemStoreCredit = async ({ userId, amount, orderId, session }) => {
  const rounded = roundMoney(amount);
  if (rounded <= 0) return { redeemed: 0, balanceAfter: await getStoreCreditBalance(userId, session) };

  const balance = await getStoreCreditBalance(userId, session);
  if (rounded > balance + 0.001) {
    throw new ApiError('Insufficient store credit balance', 400);
  }

  const user = await User.findByIdAndUpdate(
    userId,
    { $inc: { storeCreditBalance: -rounded } },
    { new: true, session, runValidators: true }
  );

  if (!user) throw new ApiError(`No user found with id: ${userId}`, 404);

  const balanceAfter = roundMoney(user.storeCreditBalance);

  await StoreCreditTransaction.create(
    [{ user: userId, type: 'redeemed', amount: rounded, order: orderId, balanceAfter }],
    { session }
  );

  return { redeemed: rounded, balanceAfter };
};

/** How a coupon remembers its buyer. */
const usageMark = ({ userId, phone }) => (userId ? { usedBy: userId } : { usedByPhones: phone });

/**
 * Reserve one use of a coupon BEFORE the order is written. One atomic update:
 *  - skips if this user already used a one-per-customer code (webhook/redirect retries),
 *  - never pushes usageCount past maxUsage, so when the last use of a "10 uses" code is
 *    taken by two customers at the same moment only one gets it.
 * Returns whether a use was reserved. Previews (guest/cart) never call this.
 * `buyer`: { userId } for an account, { phone } for a guest.
 */
const claimCouponUse = async (couponId, buyer) => {
  const mark = usageMark(buyer);
  const [field, value] = Object.entries(mark)[0];
  // Referral coupons are reusable: count every use but keep usedBy as the set of buyers.
  const repeatable = Boolean(await Coupon.exists({ _id: couponId, allowRepeatUse: true }));
  const result = await Coupon.updateOne(
    {
      _id: couponId,
      ...(repeatable ? {} : { [field]: { $ne: value } }),
      $or: [{ maxUsage: null }, { maxUsage: { $exists: false } }, { $expr: { $lt: ['$usageCount', '$maxUsage'] } }],
    },
    { $addToSet: mark, $inc: { usageCount: 1 } }
  );
  return { claimed: result.modifiedCount === 1, repeatable };
};

/** Undo claimCouponUse when the order could not be written. */
const releaseCouponUse = async (couponId, buyer, repeatable) => {
  await Coupon.updateOne(
    { _id: couponId, usageCount: { $gt: 0 } },
    { $inc: { usageCount: -1 }, ...(repeatable ? {} : { $pull: usageMark(buyer) }) }
  );
};

// ── Stock adjustments ──

/** Restore stock after cancel/refund (exported for reuse). */
export const restoreStockForOrderItems = (orderItems, session) => giveBackStock(orderItems, session);

/** Map populated cart lines to order item snapshots; validates stock/active. */
const mapCartItemsToOrderItems = (cartItems) =>
  cartItems.map((item) => {
    const product = item.product;
    if (!product?.isActive || product.stock < item.quantity) {
      const name = product?.nameEn || product?.name || 'item';
      // The cart page refreshes on this code and tells the shopper what changed.
      throw new ApiError(`Not enough stock for "${name}"`, 409, {
        code: 'OUT_OF_STOCK',
        details: {
          productId: String(product?._id ?? ''),
          name,
          nameAr: product?.nameAr || '',
          requested: item.quantity,
          available: product?.isActive ? Math.max(0, product.stock ?? 0) : 0,
        },
      });
    }
    return {
      product: product._id,
      name: product.nameEn || product.name,
      nameEn: product.nameEn || product.name,
      nameAr: product.nameAr || '',
      image: product.images?.[0] ?? null,
      // Re-resolve at checkout so an expired offer cannot keep a stale cart price.
      price: resolveProductPrice(product),
      quantity: item.quantity,
    };
  });

// ── Checkout: shipping snapshot, cart → order ──

// Default shipping method label stamped onto new orders
const DEFAULT_SHIPPING_METHOD_NAME = 'Standard delivery';

/** Build shipping price + address snapshot from zone ids / address line. */
export const buildShippingSnapshot = async ({ governorateId, districtId, addressLine, phone }) => {
  const wantOther = !districtId || String(districtId).toLowerCase() === 'other';

  const resolved = await resolveZoneRefs(
    { governorateId, districtId: wantOther ? 'other' : districtId, isOther: wantOther },
    { soft: true }
  );

  if (!resolved.ok || !resolved.governorateId) {
    throw new ApiError('Governorate not found', 404);
  }

  const governorate = await Governorate.findById(resolved.governorateId).populate('country', 'name isActive');
  if (!governorate?.isActive) throw new ApiError('Governorate not found', 404);
  if (!governorate.country?.isActive) {
    throw new ApiError('Country is not available for shipping', 400);
  }

  const line = String(addressLine || '').trim();
  if (line.length < 6) {
    throw new ApiError('addressLine must be at least 6 characters for delivery', 400);
  }

  // Fetch the district at most once (fixes the old double-fetch: resolveShipping used to
  // re-fetch the same governorate/district that had already been loaded just above).
  const wantsSpecificDistrict = !resolved.unresolved && !resolved.isOther && resolved.districtId;
  const district = wantsSpecificDistrict ? await District.findById(resolved.districtId) : null;
  const isOther = !district || !district.isCovered;
  const shippingPrice = isOther ? governorate.shippingPrice : district.shippingPrice;

  return {
    shippingPrice,
    shippingAddress: {
      countryName: governorate.country.name,
      governorateName: governorate.name,
      districtName: isOther ? 'Other' : district.name,
      addressLine: line,
      // One format for the team and the carrier: +20… / 0020… become 01xxxxxxxxx.
      phone: normalizePhone(phone) || sanitizeContactPhone(phone),
      isOther,
      countryId: governorate.country._id,
      governorateId: governorate._id,
      districtId: isOther ? null : district._id,
    },
  };
};

const CHECKOUT_PRODUCT_SELECT = 'name nameEn nameAr images price priceAfterDiscount offerEndsAt stock isActive';

/** Load the account's cart and price it for checkout. */
export const prepareCheckoutFromCart = async (userId, addressInput) => {
  const cart = await Cart.findOne({ user: userId }).populate('items.product', CHECKOUT_PRODUCT_SELECT);
  if (!cart?.items?.length) throw new ApiError('Cart is empty', 400);
  const checkout = await priceCheckout({ lines: cart.items, couponId: cart.couponId, userId, addressInput });
  return { cartId: cart._id, ...checkout };
};

/** An order that still holds its coupon use, placed with this phone (with or without an account). */
const phoneUsedCoupon = (couponId, phone) =>
  Order.exists({
    couponId,
    'shippingAddress.phone': phone,
    orderStatus: { $ne: 'cancelled' },
    paymentStatus: { $ne: 'refunded' },
  });

/** Price the bag a guest sent (product ids + quantities only; every price comes from the database). */
export const prepareGuestCheckout = async ({ items, couponCode, phone, addressInput }) => {
  const { normalizeGuestItems, findActiveCouponByCode } = await import('./cart.controller.js');
  const wanted = normalizeGuestItems(items);
  if (!wanted.length) throw new ApiError('Cart is empty', 400);
  const products = await Product.find({ _id: { $in: wanted.map((line) => line.productId) } }).select(CHECKOUT_PRODUCT_SELECT);
  const byId = new Map(products.map((product) => [String(product._id), product]));
  const lines = wanted.map((line) => ({ product: byId.get(line.productId) ?? { _id: line.productId }, quantity: line.quantity }));

  let couponId = null;
  if (couponCode) {
    const coupon = await findActiveCouponByCode(couponCode);
    if (!coupon) throw new ApiError('Cart coupon is no longer valid. Remove it and try again.', 400, { code: 'COUPON_INVALID' });
    const used = !coupon.allowRepeatUse && (coupon.usedByPhones?.includes(phone) || (await phoneUsedCoupon(coupon._id, phone)));
    if (used) throw new ApiError('You have already used this coupon', 400, { code: 'COUPON_ALREADY_USED' });
    couponId = coupon._id;
  }
  return priceCheckout({ lines, couponId, userId: null, addressInput });
};

/** Validate coupon/stock, resolve shipping + store credit. `lines`: [{ product (loaded), quantity }]. */
const priceCheckout = async ({ lines, couponId, userId, addressInput }) => {
  await refreshProductOffers(lines.map((line) => line.product).filter(Boolean));

  const orderItems = await attachBundles(mapCartItemsToOrderItems(lines));
  // Prefer live offer pricing over any stale cart line prices.
  const subtotal = roundMoney(
    orderItems.reduce((sum, item) => sum + item.price * item.quantity, 0),
  );

  let coupon = null;
  let couponCode = null;
  let couponFields = couponSnapshot(null);
  if (couponId) {
    coupon = await Coupon.findById(couponId);
    // Lazy import avoids a hard circular-import edge at module-eval time; cart.controller.js owns coupon validation.
    const { assertCouponApplicable } = await import('./cart.controller.js');
    if (assertCouponApplicable(coupon, userId, subtotal, orderItems)) {
      throw new ApiError('Cart coupon is no longer valid. Remove it and try again.', 400, { code: 'COUPON_INVALID' });
    }
    couponCode = coupon.code;
    couponFields = couponSnapshot(coupon);
  }

  // The store's promotions stack on top of the coupon, a partner's code stops at the owner's caps.
  const priced = await priceDiscounts({ coupon, lines: orderItems, subtotal });
  const couponDiscountAmount = priced.couponDiscount;
  const promotionDiscountAmount = priced.promotionDiscount;
  const discountAmount = roundMoney(couponDiscountAmount + promotionDiscountAmount);
  const { freeShipping } = priced;

  const shippingSnapshot = await buildShippingSnapshot(addressInput);
  // freeShipping coupons / promotions waive zone/governorate shipping fees entirely
  const shippingPrice = freeShipping ? 0 : shippingSnapshot.shippingPrice;
  const shipping = {
    methodName: DEFAULT_SHIPPING_METHOD_NAME,
    price: shippingPrice,
    quotedAt: new Date(),
  };

  const payable = Math.max(0, subtotal - discountAmount + shippingPrice);
  const storeCreditBalance = userId ? await getStoreCreditBalance(userId) : 0;
  const { storeCreditApplied, payableAfterCredit } = computeStoreCreditApplied(storeCreditBalance, payable);

  return {
    userId,
    orderItems,
    subtotal,
    shippingPrice,
    shipping,
    shippingAddress: shippingSnapshot.shippingAddress,
    discountAmount,
    storeCreditApplied,
    totalPrice: payableAfterCredit,
    couponCode,
    couponId,
    freeShipping,
    couponDiscountAmount: couponId ? couponDiscountAmount : null,
    promotionDiscountAmount,
    ...couponFields,
  };
};

/** Storefront URL for order details / tracking (override path via ORDER_DETAILS_PATH). */
const buildOrderDetailsUrl = (orderId) => {
  const base = (process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/$/, '');
  const path = process.env.ORDER_DETAILS_PATH || '/order-details/{orderId}';
  if (path.includes('{orderId}')) {
    return `${base}${path.replace('{orderId}', String(orderId))}`;
  }
  const sep = path.includes('?') ? '&' : '?';
  return `${base}${path}${sep}orderId=${orderId}`;
};

/** Fire-and-forget order confirmation email; never blocks/fails checkout. */
const notifyOrderConfirmation = async (order) => {
  const guest = order?.user ? null : order?.guest;
  if (!order?.user && !guest?.email) return;

  try {
    const [user, settings] = await Promise.all([
      guest ? { name: order.customerName, email: guest.email } : User.findById(order.user).select('name email'),
      SiteSettings.getSingleton(),
    ]);
    if (!user?.email) return;

    const { subject, html } = orderConfirmationTemplate({
      locale: order.locale,
      deliveryNote:
        order.locale === 'en' ? settings?.delivery?.messageEn : settings?.delivery?.messageAr,
      name: user.name,
      orderId: order._id,
      // A guest's link carries the key that opens the order.
      orderDetailsUrl: `${buildOrderDetailsUrl(order._id)}${guest ? `?key=${guestKey('order', order._id)}` : ''}`,
      items: order.items,
      subtotal: order.subtotal,
      shippingPrice: order.shippingPrice,
      discountAmount: order.discountAmount,
      storeCreditApplied: order.storeCreditApplied,
      totalPrice: order.totalPrice,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      shippingAddress: order.shippingAddress,
      createdAt: order.createdAt,
    });

    await sendEmail({ email: user.email, subject, html });
  } catch (err) {
    logger.error(`Order confirmation email failed for order ${order._id}: ${err.message}`);
  }
};

/** Admin dashboard link that opens this order's details drawer. */
const buildAdminOrderUrl = (orderId) => {
  const base = (process.env.ADMIN_URL || process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/$/, '');
  return `${base}/admin/orders?open=${encodeURIComponent(String(orderId))}`;
};

/** Public URL of a storefront static file used in emails (Oxxila/public/...). */
const buildEmailAssetUrl = (file) => {
  const base = (process.env.EMAIL_ASSETS_URL || process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/$/, '');
  return `${base}/${file}`;
};

const DEFAULT_ORDER_NOTIFY_EMAIL = 'order@oxxilapharma.com';

/** Fire-and-forget "new order" email to the orders team; never blocks/fails checkout. */
const notifyAdminNewOrder = async (order) => {
  const to = (process.env.ORDER_NOTIFY_EMAIL ?? DEFAULT_ORDER_NOTIFY_EMAIL).trim();
  if (!order || !to) return;

  try {
    const user = order.user ? await User.findById(order.user).select('name email') : null;
    const { subject, html, text } = adminNewOrderTemplate({
      orderId: order._id,
      adminOrderUrl: buildAdminOrderUrl(order._id),
      logoUrl: buildEmailAssetUrl('email/oxxila-logo.png'),
      markUrl: buildEmailAssetUrl('email/oxxila-mark.png'),
      customerName: order.customerName || user?.name,
      customerEmail: user?.email || order.guest?.email || undefined,
      items: order.items,
      subtotal: order.subtotal,
      shippingPrice: order.shippingPrice,
      discountAmount: order.discountAmount,
      couponDiscountAmount: order.couponDiscountAmount,
      promotionDiscountAmount: order.promotionDiscountAmount,
      storeCreditApplied: order.storeCreditApplied,
      totalPrice: order.totalPrice,
      couponCode: order.couponCode,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      shippingAddress: order.shippingAddress,
      createdAt: order.createdAt,
      createdByAdmin: Boolean(order.createdBy),
    });

    await sendEmail({ email: to, subject, html, text, replyTo: user?.email || order.guest?.email || undefined });
  } catch (err) {
    logger.error(`Admin new-order email failed for order ${order._id}: ${err.message}`);
  }
};

/** Persist order + stock debit + optional credit redeem + clear cart in a transaction. */
export const fulfillCheckout = async (snapshot, payment, options = {}) => {
  // stockAlreadyTaken: a card payment whose stock was held when it started.
  // strictCoupon: refuse when the coupon's last use was just taken (false once the card is charged).
  // pr: a free product for a partner ({ kind, ref, partner }): no points, no emails, no phones saved.
  const { clearCart = true, stockAlreadyTaken = false, strictCoupon = true, pr = null } = options;
  const userId = snapshot.user ?? snapshot.userId ?? null;
  const customerName = snapshot.customerName ? String(snapshot.customerName).trim() : null;
  const items = snapshot.orderItems ?? snapshot.items;
  const {
    shippingAddress,
    subtotal,
    shippingPrice,
    shipping,
    discountAmount,
    storeCreditApplied = 0,
    totalPrice,
    couponCode,
    couponId,
    couponDiscountAmount = null,
    promotionDiscountAmount = null,
    couponSource = null,
    couponOwner = null,
  } = snapshot;

  const guest = userId ? null : (snapshot.guest ?? null);
  const buyer = { userId, phone: shippingAddress?.phone };
  let coupon = { claimed: false, repeatable: false };
  if (couponId && (userId || guest)) {
    coupon = await claimCouponUse(couponId, buyer);
    if (!coupon.claimed && strictCoupon) {
      throw new ApiError('This coupon has reached its usage limit. Remove it and try again.', 409, {
        code: 'COUPON_USED_UP',
      });
    }
  }

  // A card order brings the one worked out when the shopper went to pay.
  const attribution = pr ? null : (snapshot.attribution ?? (await attributionOf(snapshot)));

  let stockTakenHere = false;
  let orderWritten = false;
  let order;
  try {
    order = await runInTransaction(async (session) => {
    const writeOpts = session ? { session } : {};
    if (!stockAlreadyTaken) {
      await takeStock(items, session);
      stockTakenHere = !session;
    }

    const [created] = await Order.create(
      [
        {
          user: userId,
          locale: snapshot.locale === 'en' ? 'en' : 'ar',
          customerName,
          ...(guest ? { guest } : {}),
          items,
          shippingAddress,
          shipping: shipping ?? { methodName: DEFAULT_SHIPPING_METHOD_NAME, price: shippingPrice, quotedAt: new Date() },
          subtotal,
          shippingPrice,
          discountAmount,
          storeCreditApplied,
          totalPrice,
          couponCode,
          couponId,
          couponDiscountAmount,
          promotionDiscountAmount,
          couponSource,
          couponOwner,
          couponVia: attribution?.via ?? snapshot.couponVia ?? null,
          attribution,
          paymentMethod: payment.method,
          paymentStatus: payment.status,
          paymentProvider: payment.provider ?? null,
          paymentReference: payment.reference ?? null,
          orderStatus: payment.orderStatus ?? 'pending',
          ...(pr ? { pr } : {}),
          ...(snapshot.createdBy ? { createdBy: snapshot.createdBy } : {}),
          ...(payment.status === 'paid' && payment.method === 'cod' && !pr
            ? { codCollectedAt: new Date() }
            : {}),
        },
      ],
      writeOpts
    );

    if (!session) orderWritten = true;

    if (storeCreditApplied > 0 && userId) {
      await redeemStoreCredit({ userId, amount: storeCreditApplied, orderId: created._id, session });
    }

    if (clearCart && userId) {
      await Cart.deleteOne({ user: userId }, writeOpts);
    }

    return created;
    });
  } catch (err) {
    // No transaction on a standalone server: undo what this attempt already took — unless the
    // order itself was written, in which case the stock and coupon belong to it.
    if (!orderWritten) {
      if (stockTakenHere) await giveBackStock(items);
      if (coupon.claimed) await releaseCouponUse(couponId, buyer, coupon.repeatable);
    }
    throw err;
  }

  void saveOrderCosts(order);
  if (pr) return order;

  // Keep every delivery phone on the customer's account (the admin customer page lists them).
  void recordUserPhones(userId, order.shippingAddress?.phone);
  // Pending loyalty points (owner of a referral code + the buyer); never blocks checkout.
  void recordOrderPoints(order);
  void markOrdered(attribution);
  // After commit so a mail failure never rolls back the order; not awaited so the
  // shopper isn't kept waiting on SMTP (notifyOrderConfirmation logs its own errors).
  void notifyOrderConfirmation(order);
  void notifyAdminNewOrder(order);
  // Only website checkouts carry it, so dashboard (B2B) orders are never reported as ad results.
  if (snapshot.adClient) void sendPurchase(order, snapshot.adClient);
  return order;
};

/** Convert an order shippingAddress snapshot into a User.addresses subdoc shape. */
const buildUserAddressFromSnapshot = (shippingAddress, { label = '', isDefault = false } = {}) => ({
  label: String(label || '').trim(),
  governorate: { id: shippingAddress.governorateId, name: shippingAddress.governorateName },
  district: shippingAddress.isOther
    ? null
    : { id: shippingAddress.districtId, name: shippingAddress.districtName },
  addressLine: shippingAddress.addressLine,
  phone: shippingAddress.phone || '',
  isOther: shippingAddress.isOther,
  isDefault: Boolean(isDefault),
});

/** Clear isDefault on all addresses except keepId. */
const clearOtherDefaults = (addresses, keepId = null) => {
  for (const entry of addresses) {
    if (!keepId || String(entry._id) !== String(keepId)) entry.isDefault = false;
  }
};

/** Resolve checkout address from saved addressId or raw zone + line input. */
export const resolveCheckoutAddressInput = async (
  userId,
  { addressId, governorateId, districtId, addressLine, phone }
) => {
  if (addressId) {
    const user = await User.findById(userId).select('addresses phone');
    const saved =
      user?.addresses?.id(addressId) || user?.addresses?.find((a) => String(a._id) === String(addressId));
    if (!saved) throw new ApiError(`No address found with id: ${addressId}`, 404);

    const heal = await healUserAddressEntry(saved, { soft: false });
    if (heal.healed) await user.save();

    // Each address carries its own delivery phone; older addresses fall back to the account phone.
    const contactPhone = sanitizeContactPhone(saved.phone) || sanitizeContactPhone(user.phone);
    if (!contactPhone) {
      throw new ApiError('A phone number is required for delivery. Add one to this address.', 400);
    }

    return {
      governorateId: saved.governorate.id,
      districtId: saved.isOther ? 'other' : saved.district?.id,
      addressLine: saved.addressLine,
      phone: contactPhone,
    };
  }

  if (!governorateId || !String(addressLine || '').trim()) {
    throw new ApiError('Provide addressId or governorateId + addressLine', 400);
  }

  const resolved = await resolveZoneRefs({
    governorateId,
    districtId: districtId ?? 'other',
    isOther: !districtId || String(districtId).toLowerCase() === 'other',
  });

  // Customer checkouts must have a phone: the one typed here, else the account phone.
  let contactPhone = sanitizeContactPhone(phone);
  if (!contactPhone && userId) {
    const user = await User.findById(userId).select('phone phones');
    contactPhone = sanitizeContactPhone(user?.phone) || sanitizeContactPhone(user?.phones?.[0]);
    if (!contactPhone) throw new ApiError('A phone number is required for delivery', 400);
  }

  return {
    governorateId: resolved.governorateId,
    districtId: resolved.isOther ? 'other' : resolved.districtId,
    addressLine,
    phone: contactPhone,
  };
};

/** Persist a new address on the user from checkout zone input. */
export const appendUserAddress = async (userId, addressInput, { label = '', isDefault = false } = {}) => {
  const user = await User.findById(userId);
  if (!user) throw new ApiError('Your account no longer exists', 404);

  const { shippingAddress } = await buildShippingSnapshot(addressInput);
  const entry = buildUserAddressFromSnapshot(shippingAddress, { label, isDefault });

  if (isDefault || user.addresses.length === 0) {
    clearOtherDefaults(user.addresses);
    entry.isDefault = true;
  }

  user.addresses.push(entry);
  await user.save();
  return user.addresses.at(-1);
};

// ── Order queries & refund helpers ──

/** Paginated Order.find with ApiFeatures + optional user populate. */
const queryPaginatedOrders = async (filter, req, { populateUser = false } = {}) => {
  const features = new ApiFeatures(Order.find(filter), req.query).filter().sort().limitFields();
  await features.paginate();

  let query = features.mongooseQuery;
  if (!req.query.fields) query = query.select(ORDER_LIST_SELECT);
  if (populateUser) query = query.populate('user', 'name email phone avatar');

  const orders = await query.lean();
  return { orders, pagination: { ...features.getPaginationResult(), results: orders.length } };
};

/** Mark paid order refunded, restore stock; idempotent if already refunded. */
const markOrderRefundedInDb = async (orderId) => {
  const refunded = await runInTransaction(async (session) => {
    const order = await Order.findOneAndUpdate(
      { _id: orderId, paymentStatus: 'paid' },
      { paymentStatus: 'refunded', orderStatus: 'cancelled' },
      { returnDocument: 'after', session }
    );

    if (!order) {
      const existing = session
        ? await Order.findById(orderId).session(session)
        : await Order.findById(orderId);
      if (existing?.paymentStatus === 'refunded') return existing;
      throw new ApiError('Order is not in a refundable state', 409);
    }

    await restoreStockForOrderItems(order.items, session);
    return order;
  });
  // After commit: reverse loyalty points + give coupon usage back.
  if (refunded?._id) void reconcileOrderPoints(refunded._id);
  return refunded;
};

/** Full Stripe/Paymob refund for a paid card order, then mark refunded in DB. */
const processCardOrderRefund = async (order) => {
  if (order.paymentStatus === 'refunded') {
    return { order, gatewayRefundId: null, alreadyRefunded: true };
  }
  if (order.paymentMethod !== 'card' || !CARD_PROVIDERS.has(order.paymentProvider)) {
    throw new ApiError('Only paid Stripe or Paymob card orders can be refunded through this endpoint', 400);
  }
  if (order.paymentStatus !== 'paid') {
    throw new ApiError('Order is not in a refundable state', 400);
  }
  if (!order.paymentReference) {
    throw new ApiError('Order has no payment reference for refund', 400);
  }

  const { createStripeRefund, resolveStripePaymentIntentId, createPaymobRefund } = await import(
    './payment.controller.js'
  );

  let gatewayRefundId;
  if (order.paymentProvider === 'stripe') {
    const paymentIntentId = await resolveStripePaymentIntentId(order.paymentReference);
    gatewayRefundId = (await createStripeRefund({ paymentIntentId })).id;
  } else {
    const refund = await createPaymobRefund({
      transactionId: order.paymentReference,
      amountCents: toMinorUnits(order.totalPrice),
    });
    gatewayRefundId = String(refund.id ?? refund.transaction_id ?? '');
  }

  const updated = await markOrderRefundedInDb(order._id);
  return { order: updated, gatewayRefundId, alreadyRefunded: false };
};

/** Idempotent DB refund sync when Stripe charge.refunded webhook fires. */
export const syncOrderRefundedFromStripe = async (paymentIntentId) => {
  if (!paymentIntentId) return null;

  const order = await Order.findOne({
    paymentProvider: 'stripe',
    paymentMethod: 'card',
    paymentStatus: 'paid',
    paymentReference: paymentIntentId,
  });

  return order ? markOrderRefundedInDb(order._id) : null;
};

/** Find an order owned by userId. */
const findUserOrder = (orderId, userId) => Order.findOne({ _id: orderId, user: userId });

/** Standard 404 ApiError for missing orders. */
const orderNotFound = (id) => new ApiError(`No order found with id: ${id}`, 404);

/** Send a single enriched order response (loads shipment). */
const respondWithOrder = async (res, order, { message, statusCode = 200 }) => {
  const shipment = await Shipment.findOne({ order: order._id }).lean();
  let carrierDeliveryDays = null;
  if (shipment?.carrier && isCommittedCarrierAssignment(shipment)) {
    const carrier = await Carrier.findById(shipment.carrier).select('deliveryDays').lean();
    carrierDeliveryDays = carrier?.deliveryDays ?? null;
  }
  // Re-fetch with user + audit so admin detail always has customer name/email/phone.
  const orderDoc = await withOrderAuditPopulate(
    Order.findById(order._id).populate('user', 'name email phone avatar'),
  );
  const [data] = await attachPrLabels([enrichOrderDocument(orderDoc ?? order, shipment, null, carrierDeliveryDays)]);
  sendResponse(res, { statusCode, message, data });
};

/** Shared list path for my-orders and admin getOrders. */
const listOrders = async (req, filter, { populateUser = false } = {}) => {
  const { orders, pagination } = await queryPaginatedOrders(filter, req, { populateUser });
  return { data: await attachPrLabels(await enrichOrdersDocuments(orders)), pagination };
};

// ── Route handlers ──

/**
 * @desc    Create COD order from cart (immediate fulfillment)
 * @route   POST /api/v1/orders
 * @access  Private
 */
export const createOrder = asyncHandler(async (req, res, next) => {
  const { addressId, governorateId, districtId, addressLine, phone, paymentMethod, saveAddress, label, setAsDefault, locale } =
    req.body;

  if (paymentMethod !== 'cod') {
    return next(
      new ApiError(
        'Card payments must use POST /api/v1/orders/payment-session. Order is created after payment succeeds.',
        400
      )
    );
  }

  const codEnabled = await PaymentGateway.isGatewayEnabled('cod');
  if (!codEnabled) {
    return next(new ApiError('Cash on Delivery is currently disabled', 400));
  }

  const userId = req.user._id;
  const addressInput = { addressId, governorateId, districtId, addressLine, phone };
  const resolved = await resolveCheckoutAddressInput(userId, addressInput);
  const checkout = await prepareCheckoutFromCart(userId, resolved);

  // Only inline addresses are saved; picking a saved address never duplicates it.
  if (saveAddress && !addressId) {
    await appendUserAddress(userId, resolved, { label, isDefault: setAsDefault ?? false });
  }

  const order = await fulfillCheckout(
    { ...checkout, userId, locale: locale === 'en' ? 'en' : 'ar', ref: req.body.ref, adClient: adClientOf(req) },
    { method: 'cod', status: 'pending' }
  );
  await respondWithOrder(res, order, { statusCode: 201, message: 'Order created successfully' });
});

// ── Guest checkout (no account) ──

/** Contact + priced bag shared by the guest cash and card checkouts. */
export const prepareGuestOrder = async (body) => {
  const phone = normalizePhone(body.phone);
  const addressInput = await resolveCheckoutAddressInput(null, { ...body, addressId: undefined, phone });
  const checkout = await prepareGuestCheckout({ items: body.items, couponCode: body.couponCode, phone, addressInput });
  return {
    ...checkout,
    customerName: String(body.name).trim(),
    guest: { email: String(body.email ?? '').trim().toLowerCase() || null },
    locale: body.locale === 'en' ? 'en' : 'ar',
    ref: body.ref,
  };
};

/**
 * @desc    Cash order without an account
 * @route   POST /api/v1/orders/guest
 * @access  Public
 */
export const createGuestOrder = asyncHandler(async (req, res, next) => {
  if (!(await PaymentGateway.isGatewayEnabled('cod'))) {
    return next(new ApiError('Cash on Delivery is currently disabled', 400));
  }
  const order = await fulfillCheckout(
    { ...(await prepareGuestOrder(req.body)), adClient: adClientOf(req) },
    { method: 'cod', status: 'pending' },
  );
  sendResponse(res, {
    statusCode: 201,
    message: 'Order created successfully',
    data: { orderId: order._id, key: guestKey('order', order._id) },
  });
});

/** Opens a guest order by id + key; anything else looks like a missing order. */
export const loadGuestOrder = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const order = isGuestKey('order', id, req.query.key) ? await Order.findOne({ _id: id, user: null, guest: { $ne: null } }) : null;
  if (!order) return next(orderNotFound(id));
  req.guestOrder = order;
  next();
});

/** Newest guest order whose shown number (the end of its id) and phone both match, or null. */
export const findGuestOrderByNumber = async (number, phone) => {
  const code = String(number ?? '').trim().replace(/^#?\s*(?:OX)?[-\s]*/i, '').toLowerCase();
  const normalized = normalizePhone(phone);
  if (!/^[a-f\d]{5,24}$/.test(code) || !normalized) return null;
  const orders = await Order.find({ 'shippingAddress.phone': normalized, user: null, guest: { $ne: null } })
    .select('_id')
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();
  return orders.find((order) => String(order._id).endsWith(code)) ?? null;
};

/**
 * @desc    Opens the tracking page for an order placed without an account
 * @route   POST /api/v1/orders/guest/find  { number, phone }
 * @access  Public
 */
export const findGuestOrder = asyncHandler(async (req, res, next) => {
  const order = await findGuestOrderByNumber(req.body?.number, req.body?.phone);
  if (!order) return next(new ApiError('No order matches this number and phone', 404, { code: 'ORDER_NOT_FOUND' }));
  sendResponse(res, { message: 'Order found', data: { orderId: order._id, key: guestKey('order', order._id) } });
});

/**
 * @desc    The guest's own order
 * @route   GET /api/v1/orders/guest/:id?key=
 * @access  Public (key)
 */
export const getGuestOrder = asyncHandler(async (req, res) => {
  await respondWithOrder(res, req.guestOrder, { message: 'Order retrieved successfully' });
});

/** Resolve product line price: optional B2B override, else live offer/list price. */
const resolveLineUnitPrice = (product, unitPrice) => {
  if (unitPrice != null && Number.isFinite(Number(unitPrice))) {
    return roundMoney(Number(unitPrice));
  }
  return roundMoney(resolveProductPrice(product));
};

/** Map admin B2B item payload → order item snapshots (validates stock/active). */
const mapB2BItemsToOrderItems = async (items) => {
  const merged = new Map();
  for (const item of items) {
    const key = String(item.productId);
    const prev = merged.get(key);
    if (prev) {
      prev.quantity += item.quantity;
      if (item.unitPrice != null) prev.unitPrice = item.unitPrice;
    } else {
      merged.set(key, {
        productId: item.productId,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
      });
    }
  }
  const normalized = [...merged.values()];

  const productIds = normalized.map((item) => item.productId);
  const products = await Product.find({ _id: { $in: productIds } }).select(
    'name nameEn nameAr images price priceAfterDiscount offerEndsAt stock isActive'
  );
  const byId = new Map(products.map((p) => [String(p._id), p]));

  return normalized.map((item) => {
    const product = byId.get(String(item.productId));
    if (!product) throw new ApiError(`No product found with id: ${item.productId}`, 404);
    if (!product.isActive) {
      throw new ApiError(`Product is no longer available: ${product.name}`, 400);
    }
    if (product.stock < item.quantity) {
      throw new ApiError(`Not enough stock for "${product.name}"`, 400);
    }

    return {
      product: product._id,
      name: product.nameEn || product.name,
      nameEn: product.nameEn || product.name,
      nameAr: product.nameAr || '',
      image: product.images?.[0] ?? null,
      price: resolveLineUnitPrice(product, item.unitPrice),
      quantity: item.quantity,
    };
  });
};

/** Build checkout snapshot for admin-created B2B orders (no cart / no registered user). */
const prepareB2BCheckout = async ({
  customerName,
  userId = null,
  items,
  addressInput,
  couponCode,
  forceFreeShipping = false,
}) => {
  const orderItems = await attachBundles(await mapB2BItemsToOrderItems(items));
  const subtotal = roundMoney(orderItems.reduce((sum, item) => sum + item.price * item.quantity, 0));

  let discountAmount = 0;
  let couponId = null;
  let normalizedCouponCode = null;
  let couponFields = couponSnapshot(null);
  let freeShipping = Boolean(forceFreeShipping);

  if (couponCode) {
    const coupon = await Coupon.findOne({
      code: String(couponCode).toUpperCase(),
      isActive: true,
    });
    const { assertCouponApplicable } = await import('./cart.controller.js');
    // Per-user coupon rules apply only when the order is for a registered customer.
    if (!coupon || assertCouponApplicable(coupon, userId, subtotal)) {
      throw new ApiError('Invalid or inapplicable coupon', 400);
    }
    const priced = await priceDiscounts({ coupon, lines: null, subtotal, withPromotions: false });
    freeShipping = freeShipping || priced.freeShipping;
    discountAmount = priced.couponDiscount;
    couponId = coupon._id;
    normalizedCouponCode = coupon.code;
    couponFields = couponSnapshot(coupon);
  }

  const shippingSnapshot = await buildShippingSnapshot(addressInput);
  const shippingPrice = freeShipping ? 0 : shippingSnapshot.shippingPrice;
  const shipping = {
    methodName: DEFAULT_SHIPPING_METHOD_NAME,
    price: shippingPrice,
    quotedAt: new Date(),
  };
  const totalPrice = Math.max(0, roundMoney(subtotal - discountAmount + shippingPrice));

  return {
    userId,
    customerName,
    orderItems,
    subtotal,
    shippingPrice,
    shipping,
    shippingAddress: shippingSnapshot.shippingAddress,
    discountAmount,
    storeCreditApplied: 0,
    totalPrice,
    couponCode: normalizedCouponCode,
    couponId,
    freeShipping,
    ...couponFields,
  };
};

/**
 * @desc    Create B2B order from admin dashboard (no cart; free-text name or an existing customer via userId)
 * @route   POST /api/v1/orders/b2b
 * @access  Admin
 */
export const createOrderB2B = asyncHandler(async (req, res, next) => {
  const {
    customerName,
    userId,
    items,
    governorateId,
    districtId,
    addressLine,
    phone,
    couponCode,
    freeShipping,
    paymentMethod = 'cod',
    markPaid = false,
  } = req.body;

  if (paymentMethod !== 'cod') {
    return next(new ApiError('B2B orders currently support paymentMethod: cod only', 400));
  }

  // Optional: the order is for a customer already registered on the website. It is then linked
  // to their account (shows in their orders, phone falls back to theirs, confirmation email).
  let customer = null;
  if (userId) {
    customer = await User.findById(userId).select('name active').lean();
    if (!customer) return next(new ApiError(`No customer found with id: ${userId}`, 404));
  }

  const addressInput = await resolveCheckoutAddressInput(customer?._id ?? null, {
    governorateId,
    districtId,
    addressLine,
    phone,
  });

  const checkout = await prepareB2BCheckout({
    customerName: String(customerName ?? '').trim() || customer?.name || '',
    userId: customer?._id ?? null,
    items,
    addressInput,
    couponCode,
    forceFreeShipping: Boolean(freeShipping),
  });

  const order = await fulfillCheckout(
    { ...checkout, createdBy: req.user._id },
    {
      method: 'cod',
      status: markPaid ? 'paid' : 'pending',
      orderStatus: 'pending',
    },
    { clearCart: false }
  );

  recordAdminActivity(req, {
    tab: 'orders',
    action: 'create',
    resourceType: 'order',
    resourceId: order._id,
    resourceLabel: buildOrderActivityLabel(order, checkout.customerName),
    summary: `Created B2B order ${buildOrderActivityLabel(order, checkout.customerName)}`,
  });

  await respondWithOrder(res, order, {
    statusCode: 201,
    message: 'B2B order created successfully',
  });
});

/**
 * @desc    List current user's orders
 * @route   GET /api/v1/orders/my-orders
 * @access  Private
 */
/** `?group=` shortcuts for the customer orders page (Express 5's simple parser has no `[in]`). */
const MY_ORDER_STATUS_GROUPS = {
  active: ['pending', 'confirmed', 'processing', 'shipped', 'out_for_delivery', 'failed_attempt'],
  delivered: ['delivered'],
  cancelled: ['cancelled'],
};
const MY_ORDER_ITEM_PREVIEW_LIMIT = 4;

export const getMyOrders = asyncHandler(async (req, res) => {
  const userId = req.user._id;
  // ApiFeatures.filter() merges every query key into the Mongo filter AFTER `{ user }`,
  // so a raw `?user=<id>` would override ownership. Strip it along with our own `group` key.
  const { user: _ignoredUser, group, ...query } = req.query;

  const filter = { user: userId };
  if (group && MY_ORDER_STATUS_GROUPS[group]) {
    filter.orderStatus = { $in: MY_ORDER_STATUS_GROUPS[group] };
    delete query.orderStatus;
  } else if (group === 'returns') {
    // Orders already marked returned, plus any order with a return request on file.
    const orderIdsWithReturns = await ReturnRequest.distinct('order', { user: userId });
    filter.$or = [
      { orderStatus: { $in: ['returned', 'partially_returned'] } },
      { _id: { $in: orderIdsWithReturns } },
    ];
    delete query.orderStatus;
  }

  const { data, pagination } = await listOrders({ query }, filter);

  // List rows project items out; attach a few thumbnails for the order cards.
  const previews = data.length
    ? await Order.aggregate([
        { $match: { _id: { $in: data.map((order) => order._id) } } },
        {
          $project: {
            itemPreviews: {
              $slice: [
                {
                  $map: {
                    input: '$items',
                    as: 'item',
                    in: {
                      name: '$$item.name',
                      nameEn: '$$item.nameEn',
                      nameAr: '$$item.nameAr',
                      image: '$$item.image',
                    },
                  },
                },
                MY_ORDER_ITEM_PREVIEW_LIMIT,
              ],
            },
          },
        },
      ])
    : [];
  const previewById = new Map(previews.map((row) => [String(row._id), row.itemPreviews ?? []]));
  const withPreviews = data.map((order) => ({
    ...order,
    itemPreviews: previewById.get(String(order._id)) ?? [],
  }));

  sendResponse(res, { message: 'Orders retrieved successfully', data: withPreviews, pagination });
});

/**
 * @desc    Get one order for current user
 * @route   GET /api/v1/orders/my-orders/:id
 * @access  Private
 */
export const getMyOrder = asyncHandler(async (req, res, next) => {
  const order = await findUserOrder(req.params.id, req.user._id);
  if (!order) return next(orderNotFound(req.params.id));
  await respondWithOrder(res, order, { message: 'Order retrieved successfully' });
});

/**
 * @desc    List all orders (admin)
 * @route   GET /api/v1/orders
 * @access  Admin
 */
export const getOrders = asyncHandler(async (req, res) => {
  // ?pr=only shows PR orders (free products for partners), ?pr=exclude hides them.
  const { pr, ...query } = req.query;
  const filter = pr === 'only' ? { pr: { $ne: null } } : pr === 'exclude' ? { pr: null } : {};
  const { data, pagination } = await listOrders({ query }, filter, { populateUser: true });
  sendResponse(res, { message: 'Orders retrieved successfully', data, pagination });
});

/**
 * @desc    Get one order (admin)
 * @route   GET /api/v1/orders/:id
 * @access  Admin
 */
export const getOrder = asyncHandler(async (req, res, next) => {
  const order = await Order.findById(req.params.id).populate('user', 'name email phone avatar');
  if (!order) return next(orderNotFound(req.params.id));
  await respondWithOrder(res, order, { message: 'Order retrieved successfully' });
});

/**
 * @desc    Update order status (admin)
 * @route   PATCH /api/v1/orders/:id/status
 * @access  Admin
 */
export const updateOrderStatus = asyncHandler(async (req, res, next) => {
  const existing = await Order.findById(req.params.id);
  if (!existing) return next(orderNotFound(req.params.id));

  const update = { orderStatus: req.body.orderStatus, statusUpdatedBy: req.user._id };
  if (req.body.orderStatus === 'delivered' && !existing.deliveredAt) {
    update.deliveredAt = new Date();
    if (existing.paymentMethod === 'cod' && existing.paymentStatus === 'pending') {
      update.paymentStatus = 'paid';
      update.codCollectedAt = new Date();
    }
  }

  const order = await Order.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true })
    .populate('user', 'name email phone avatar');
  // Delivered → confirm pending points; cancelled/returned → reverse them.
  void reconcileOrderPoints(order._id);
  // Cancelled/returned by hand → the goods are back: give the stock back once.
  await returnOrderStock(order._id, existing.orderStatus);

  const orderLabel = buildOrderActivityLabel(order);

  recordAdminActivity(req, {
    tab: 'orders',
    action: 'update',
    resourceType: 'order',
    resourceId: order._id,
    resourceLabel: orderLabel,
    summary: `Updated ${orderLabel} status to "${req.body.orderStatus}"`,
    changes: buildFieldChange('orderStatus', existing.orderStatus, req.body.orderStatus),
  });

  await respondWithOrder(res, order, { message: 'Order status updated successfully' });
});

/**
 * @desc    Cancel order (user: pending/processing only; admin: any except delivered/cancelled)
 * @route   PATCH /api/v1/orders/:id/cancel
 * @access  Private (user or admin)
 */
export const cancelOrder = asyncHandler(async (req, res, next) => {
  const isAdmin = req.user?.role === 'admin';
  let order = req.guestOrder; // set by loadGuestOrder
  if (!order) order = isAdmin ? await Order.findById(req.params.id) : await findUserOrder(req.params.id, req.user._id);

  if (!order) return next(orderNotFound(req.params.id));

  const blocked = isAdmin
    ? ADMIN_BLOCKED_CANCEL_STATUSES.has(order.orderStatus)
    : !USER_CANCELLABLE_STATUSES.has(order.orderStatus);

  if (blocked) {
    const message = isAdmin
      ? `Order cannot be cancelled while status is "${order.orderStatus}".`
      : `Order cannot be cancelled while status is "${order.orderStatus}". Only pending or processing orders can be cancelled.`;
    return next(new ApiError(message, 400));
  }

  // Guarded by the status we just validated: a concurrent cancel/status change can't double-restore stock.
  const updated = await runInTransaction(async (session) => {
    const writeOpts = session ? { session } : {};
    const doc = await Order.findOneAndUpdate(
      { _id: order._id, orderStatus: order.orderStatus },
      {
        orderStatus: 'cancelled',
        cancelledAt: new Date(),
        cancellationReason: req.body.reason?.trim() || null,
        cancelledBy: isAdmin ? 'admin' : 'user',
        stockReturnedAt: new Date(),
        ...(isAdmin ? { statusUpdatedBy: req.user._id } : {}),
      },
      { new: true, runValidators: true, ...writeOpts }
    );
    // A PR order's units belong to PR stock: nothing goes back to the store.
    if (doc && !order.pr) await restoreStockForOrderItems(order.items, session);
    return doc;
  });

  if (!updated) {
    return next(new ApiError('The order status changed. Please refresh and try again.', 409));
  }
  void reconcileOrderPoints(updated._id);

  if (isAdmin) {
    const orderLabel = buildOrderActivityLabel(updated);
    recordAdminActivity(req, {
      tab: 'orders',
      action: 'cancel',
      resourceType: 'order',
      resourceId: updated._id,
      resourceLabel: orderLabel,
      summary: `Cancelled ${orderLabel}`,
    });
  }

  await respondWithOrder(res, updated, { message: 'Order cancelled successfully' });
});

/**
 * @desc    Full refund for a paid card order — Stripe or Paymob (admin)
 * @route   POST /api/v1/orders/:id/refund
 * @access  Admin
 */
export const refundOrder = asyncHandler(async (req, res, next) => {
  const order = await Order.findById(req.params.id);
  if (!order) return next(orderNotFound(req.params.id));

  const { order: updated, gatewayRefundId, alreadyRefunded } = await processCardOrderRefund(order);

  await Order.findByIdAndUpdate(updated._id, { statusUpdatedBy: req.user._id });

  const orderLabel = buildOrderActivityLabel(updated);

  recordAdminActivity(req, {
    tab: 'orders',
    action: 'refund',
    resourceType: 'order',
    resourceId: updated._id,
    resourceLabel: orderLabel,
    summary: alreadyRefunded
      ? `${orderLabel} was already refunded`
      : `Refunded ${orderLabel}`,
  });

  sendResponse(res, {
    message: alreadyRefunded ? 'Order is already refunded' : 'Order refunded successfully',
    data: {
      order: updated,
      gatewayRefundId,
      stripeRefundId: order.paymentProvider === 'stripe' ? gatewayRefundId : null,
    },
  });
});
