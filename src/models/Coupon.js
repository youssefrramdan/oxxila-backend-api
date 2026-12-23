// src/models/Coupon.js
import mongoose from 'mongoose';

/** Types an admin can create from the dashboard. */
export const COUPON_DISCOUNT_TYPES = ['percentage', 'fixed', 'freeShipping'];
/** All types, incl. `freeProduct` (only issued by loyalty rewards). */
export const ALL_COUPON_DISCOUNT_TYPES = [...COUPON_DISCOUNT_TYPES, 'freeProduct'];
/** admin = made in the dashboard, referral = a customer's invite code, reward = points redemption. */
export const COUPON_SOURCES = ['admin', 'referral', 'reward'];

const couponSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: [true, 'Coupon code is required'],
      unique: true,
      uppercase: true,
      trim: true,
      minlength: [3, 'Coupon code must be at least 3 characters'],
      maxlength: [20, 'Coupon code cannot exceed 20 characters'],
    },
    discountType: {
      type: String,
      enum: ALL_COUPON_DISCOUNT_TYPES,
      required: [true, 'Discount type is required'],
    },
    discountValue: {
      type: Number,
      required: [true, 'Discount value is required'],
      min: [0, 'Discount value must be positive'],
      default: 0,
    },
    maxUsage: {
      type: Number,
      default: null,
    },
    usageCount: {
      type: Number,
      default: 0,
    },
    usedBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    /** Guests are told apart by delivery phone (normalised, see utils/phoneNumber.js). */
    usedByPhones: { type: [String], default: undefined },
    expiresAt: {
      type: Date,
      default: null,
    },
    minOrderAmount: {
      type: Number,
      default: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // --- Loyalty / referral ---
    source: { type: String, enum: COUPON_SOURCES, default: 'admin', index: true },
    /** Referral coupons: the customer who earns points when it is used. */
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    /** Reward coupons: only this customer may apply it. */
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    /** Referral coupons can be used on every order (skips the once-per-customer rule). */
    allowRepeatUse: { type: Boolean, default: false },
    /** `freeProduct` coupons: the product that becomes free (one unit). */
    freeProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
    /** Reward coupons: the catalog reward that was redeemed. */
    reward: { type: mongoose.Schema.Types.ObjectId, ref: 'Reward', default: null },
  },
  { timestamps: true }
);

couponSchema.pre('validate', function () {
  if (this.discountType === 'freeShipping') {
    this.discountValue = 0;
    return;
  }
  if (this.discountType === 'freeProduct') {
    this.discountValue = 0;
    if (!this.freeProduct) this.invalidate('freeProduct', 'A free-product coupon needs a product');
    return;
  }
  if (this.discountType === 'percentage' && this.discountValue > 100) {
    this.invalidate('discountValue', 'Percentage discount cannot exceed 100%');
  }
});

couponSchema.index({ expiresAt: 1 });

const Coupon = mongoose.model('Coupon', couponSchema);
export default Coupon;
