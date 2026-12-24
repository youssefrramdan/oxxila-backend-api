// src/models/PaymentSession.js
import mongoose from 'mongoose';
import { attributionSchema } from './attribution.schema.js';

const paymentItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true, trim: true },
    // Bilingual snapshot so card orders keep Arabic names (strict mode drops unknown keys).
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
  { _id: false }
);

const paymentShippingSelectionSchema = new mongoose.Schema(
  {
    methodName: { type: String, default: 'Standard delivery' },
    price: { type: Number, min: 0, default: 0 },
    quotedAt: { type: Date, default: null },
  },
  { _id: false }
);

const paymentShippingAddressSchema = new mongoose.Schema(
  {
    countryName: { type: String, required: true, trim: true },
    governorateName: { type: String, required: true, trim: true },
    districtName: { type: String, required: true, trim: true },
    addressLine: { type: String, required: true, trim: true },
    phone: { type: String, trim: true, default: '' },
    isOther: { type: Boolean, default: false },
    countryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Country', required: true },
    governorateId: { type: mongoose.Schema.Types.ObjectId, ref: 'Governorate', required: true },
    districtId: { type: mongoose.Schema.Types.ObjectId, ref: 'District', default: null },
  },
  { _id: false }
);

const paymentSessionSchema = new mongoose.Schema(
  {
    // null = a shopper without an account (see `guest`).
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
      required: [function () { return !this.guest; }, 'A payment session needs an account or guest details'],
    },
    guest: {
      type: new mongoose.Schema({ email: { type: String, trim: true, lowercase: true, default: null } }, { _id: false }),
      default: undefined,
    },
    /** Browser ids for the Meta purchase event; cleared once the order exists. */
    adClient: {
      type: new mongoose.Schema({ fbp: String, fbc: String, ip: String, ua: String }, { _id: false }),
      default: undefined,
    },
    customerName: { type: String, trim: true, default: null, maxlength: 100 },
    items: {
      type: [paymentItemSchema],
      validate: {
        validator: (v) => Array.isArray(v) && v.length > 0,
        message: 'Payment session must contain at least one item',
      },
    },
    locale: { type: String, enum: ['ar', 'en'], default: 'ar' },
    shippingAddress: { type: paymentShippingAddressSchema, required: true },
    shipping: { type: paymentShippingSelectionSchema, default: () => ({}) },
    subtotal: { type: Number, required: true, min: 0 },
    shippingPrice: { type: Number, required: true, min: 0 },
    discountAmount: { type: Number, default: 0, min: 0 },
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
    attribution: { type: attributionSchema, default: null },
    provider: { type: String, enum: ['stripe', 'paymob'], required: true },
    providerSessionId: { type: String, required: true, index: true },
    status: {
      type: String,
      // refunded: paid after its stock hold ran out and the item had sold out → money sent back.
      enum: ['pending', 'processing', 'completed', 'failed', 'expired', 'refunded'],
      default: 'pending',
      index: true,
    },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    expiresAt: { type: Date, required: true },
    // Stock set aside when the shopper goes to pay, so nobody else can buy the same last unit
    // meanwhile. Released by the sweeper after reservedUntil (see utils/stockHolds.js).
    stockReserved: { type: Boolean, default: false, index: true },
    reservedUntil: { type: Date, default: null },
    refundReason: { type: String, default: null },
    refundReference: { type: String, default: null },
  },
  { timestamps: true }
);

paymentSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const PaymentSession = mongoose.model('PaymentSession', paymentSessionSchema);
export default PaymentSession;
