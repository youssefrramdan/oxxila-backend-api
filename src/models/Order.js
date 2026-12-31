// src/models/Order.js
import mongoose from 'mongoose';
import { attributionSchema } from './attribution.schema.js';

const orderItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true, trim: true },
    nameEn: { type: String, trim: true, default: '' },
    nameAr: { type: String, trim: true, default: '' },
    image: { type: String, default: null },
    price: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    /** A bundle's parts as they were when it was bought: what stock took and what to pack. */
    bundle: {
      type: [
        new mongoose.Schema(
          {
            product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
            quantity: { type: Number, required: true, min: 1 },
            nameEn: { type: String, default: '' },
            nameAr: { type: String, default: '' },
          },
          { _id: false }
        ),
      ],
      default: undefined,
    },
  },
);

const shippingSelectionSchema = new mongoose.Schema(
  {
    methodName: { type: String, default: 'Standard delivery' },
    price: { type: Number, min: 0, default: 0 },
    quotedAt: { type: Date, default: null },
  },
  { _id: false }
);

const shippingAddressSchema = new mongoose.Schema(
  {
    countryName: { type: String, required: true, trim: true },
    governorateName: { type: String, required: true, trim: true },
    districtName: { type: String, required: true, trim: true },
    addressLine: { type: String, required: true, trim: true },
    // Delivery contact snapshot — not tied to the account phone.
    phone: { type: String, trim: true, default: '' },
    isOther: { type: Boolean, default: false },
    countryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Country', required: true },
    governorateId: { type: mongoose.Schema.Types.ObjectId, ref: 'Governorate', required: true },
    districtId: { type: mongoose.Schema.Types.ObjectId, ref: 'District', default: null },
  },
  { _id: false }
);

const fulfillmentSchema = new mongoose.Schema(
  {
    attempts: { type: Number, default: 0, min: 0 },
    exceptionReason: { type: String, default: null },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    // Language the shopper used at checkout — drives the order emails.
    locale: { type: String, enum: ['ar', 'en'], default: 'ar' },
    // Free-text customer label for admin/B2B orders that are not tied to a registered User
    customerName: { type: String, trim: true, default: null, maxlength: 100 },
    /** Set when the shopper ordered without an account; name and phone are on the order itself. */
    guest: {
      type: new mongoose.Schema({ email: { type: String, trim: true, lowercase: true, default: null } }, { _id: false }),
      default: undefined,
    },
    items: {
      type: [orderItemSchema],
      validate: {
        validator: (v) => Array.isArray(v) && v.length > 0,
        message: 'Order must contain at least one item',
      },
    },
    shippingAddress: { type: shippingAddressSchema, required: true },
    shipping: { type: shippingSelectionSchema, default: () => ({}) },
    fulfillment: { type: fulfillmentSchema, default: () => ({ attempts: 0 }) },
    subtotal: { type: Number, required: true, min: 0 },
    shippingPrice: { type: Number, required: true, min: 0 },
    discountAmount: { type: Number, default: 0, min: 0 },
    /** What the returned goods were paid (after their share of the discount), so a sale can be counted net. */
    returnedAmount: { type: Number, default: 0, min: 0 },
    storeCreditApplied: { type: Number, default: 0, min: 0 },
    totalPrice: { type: Number, required: true, min: 0 },
    couponCode: { type: String, default: null },
    couponId: { type: mongoose.Schema.Types.ObjectId, ref: 'Coupon', default: null },
    // Split of discountAmount for reports (orders before this field existed: null).
    couponDiscountAmount: { type: Number, default: null, min: 0 },
    promotionDiscountAmount: { type: Number, default: null, min: 0 },
    couponSource: { type: String, enum: ['admin', 'referral', 'reward', null], default: null },
    couponOwner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    /** Where the partner's link was shared (constants/shareSources.js); null = direct. */
    couponVia: { type: String, default: null },
    /** Whose sale it is and why. Not part of what customers read. */
    attribution: { type: attributionSchema, default: null, select: false },
    /** Set once coupon usage was given back after a cancel/refund (idempotency guard). */
    couponUsageReleasedAt: { type: Date, default: null },
    paymentMethod: { type: String, enum: ['cod', 'card'], required: true },
    paymentProvider: { type: String, enum: ['stripe', 'paymob'], default: null },
    paymentReference: { type: String, default: null },
    paymentStatus: {
      type: String,
      enum: ['pending', 'paid', 'refunded'],
      default: 'pending',
    },
    codCollectedAt: { type: Date, default: null },
    orderStatus: {
      type: String,
      enum: [
        'pending',
        'confirmed',
        'processing',
        'shipped',
        'out_for_delivery',
        'failed_attempt',
        'returned',
        'partially_returned',
        'delivered',
        'cancelled',
      ],
      default: 'pending',
    },
    deliveredAt: { type: Date, default: null, index: true },
    cancelledAt: { type: Date, default: null },
    /** When this order's stock was given back (cancel / return). Set once; guards double restock. */
    stockReturnedAt: { type: Date, default: null },
    cancellationReason: { type: String, default: null },
    cancelledBy: { type: String, enum: ['user', 'admin'], default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    /** PR order (a free product for a partner): not a sale. null = a normal order. */
    pr: {
      type: new mongoose.Schema(
        {
          kind: { type: String, enum: ['campaign', 'batch', 'gift'], required: true },
          ref: { type: mongoose.Schema.Types.ObjectId, required: true },
          partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
          /** The partner was told it shipped. */
          shippedNotifiedAt: { type: Date, default: null },
        },
        { _id: false }
      ),
      default: null,
    },
    /** The email asking for a review (services/reviewRequests.js). `result`: null = not yet, 'sending', 'sent', 'failed', or why nobody was asked. */
    reviewRequest: {
      type: new mongoose.Schema(
        {
          result: { type: String, default: null },
          at: { type: Date, default: null },
          attempts: { type: Number, default: 0 },
          nextAt: { type: Date, default: null },
        },
        { _id: false }
      ),
      default: undefined,
      select: false,
    },
    statusUpdatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // Created by src/scripts/seedTestDeliveredOrders.js — lets `--clean` find and remove them.
    isTestSeed: { type: Boolean, default: false, select: false },
  },
  { timestamps: true }
);

orderSchema.index({ user: 1, createdAt: -1 });
// Guest checkout: has this phone used this one-per-customer code?
orderSchema.index({ couponId: 1, 'shippingAddress.phone': 1 });
// Has this phone ordered before, with or without an account?
orderSchema.index({ 'shippingAddress.phone': 1, createdAt: 1 });
orderSchema.index({ paymentStatus: 1 });
orderSchema.index({ orderStatus: 1 });
orderSchema.index({ user: 1, orderStatus: 1, deliveredAt: -1 });
orderSchema.index({ 'pr.partner': 1 });
// Partner challenges count the orders placed with one partner's code inside a period.
orderSchema.index({ couponOwner: 1, createdAt: -1 });
orderSchema.index({ 'attribution.partner': 1, createdAt: -1 });
orderSchema.index({ 'attribution.linkPartner': 1, createdAt: -1 }, { partialFilterExpression: { 'attribution.linkPartner': { $type: 'objectId' } } });

const Order = mongoose.model('Order', orderSchema);
export default Order;
