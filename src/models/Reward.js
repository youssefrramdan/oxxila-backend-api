// src/models/Reward.js
import mongoose from 'mongoose';

export const REWARD_TYPES = ['fixed', 'percentage', 'freeShipping', 'freeProduct'];

/** Catalog of things customers can buy with points (managed in the dashboard). */
const rewardSchema = new mongoose.Schema(
  {
    nameEn: { type: String, trim: true, required: [true, 'English name is required'], maxlength: 80 },
    nameAr: { type: String, trim: true, required: [true, 'Arabic name is required'], maxlength: 80 },
    descriptionEn: { type: String, trim: true, maxlength: 200, default: '' },
    descriptionAr: { type: String, trim: true, maxlength: 200, default: '' },
    type: { type: String, enum: REWARD_TYPES, required: [true, 'Reward type is required'] },
    /** EGP off (fixed) or % off (percentage); unused for freeShipping/freeProduct. */
    value: { type: Number, min: 0, default: 0 },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
    pointsCost: { type: Number, required: [true, 'Points cost is required'], min: 1 },
    minOrderAmount: { type: Number, min: 0, default: 0 },
    /** How long the coupon from a redemption stays valid. */
    validityDays: { type: Number, min: 1, max: 365, default: 30 },
    /** `partners`: only certified partners see and redeem it. */
    audience: { type: String, enum: ['all', 'partners'], default: 'all' },
    isActive: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

rewardSchema.pre('validate', function validateReward() {
  if (this.type === 'freeProduct' && !this.product) this.invalidate('product', 'Pick the free product');
  if (this.type === 'percentage' && (this.value <= 0 || this.value > 100)) {
    this.invalidate('value', 'Percentage must be between 1 and 100');
  }
  if (this.type === 'fixed' && this.value <= 0) this.invalidate('value', 'Amount must be more than 0');
  if (this.type !== 'freeProduct') this.product = null;
  if (this.type === 'freeShipping' || this.type === 'freeProduct') this.value = 0;
});

rewardSchema.index({ isActive: 1, sortOrder: 1, pointsCost: 1 });

const Reward = mongoose.model('Reward', rewardSchema);
export default Reward;
