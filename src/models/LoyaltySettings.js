// src/models/LoyaltySettings.js
import mongoose from 'mongoose';

/** Singleton: referral discount + how many points each event is worth (set in the dashboard). */
const loyaltySettingsSchema = new mongoose.Schema(
  {
    singletonKey: { type: String, default: 'main', unique: true, immutable: true },
    enabled: { type: Boolean, default: true },
    /** Discount friends get with a customer's invite coupon. */
    referralDiscountType: { type: String, enum: ['percentage', 'fixed'], default: 'percentage' },
    referralDiscountValue: { type: Number, min: 0, default: 10 },
    referralMinOrder: { type: Number, min: 0, default: 0 },
    /** Points to the coupon owner when a NEW customer's first order uses the code. */
    firstOrderPoints: { type: Number, min: 0, default: 100 },
    /** Points to the owner when an existing customer uses the code. */
    repeatCustomerPoints: { type: Number, min: 0, default: 40 },
    /** Points to the owner when they use their own code. */
    selfUsePoints: { type: Number, min: 0, default: 20 },
    /** Points to every buyer on their own delivered order. */
    ownPurchasePoints: { type: Number, min: 0, default: 10 },
    /** Points on account creation. */
    signupBonusPoints: { type: Number, min: 0, default: 50 },
    // --- Certified partners ---
    /** Default commission (% of the order after discounts, shipping excluded). */
    partnerCommissionRate: { type: Number, min: 0, max: 100, default: 20 },
    /** Days after delivery before a commission can be withdrawn (returns window). */
    partnerHoldDays: { type: Number, min: 0, max: 90, default: 14 },
    partnerMinWithdrawal: { type: Number, min: 0, default: 500 },
    /** Pay commission when partners order with their own code. */
    partnerSelfCommission: { type: Boolean, default: false },
    /** Where new withdrawal requests are announced (empty = no email). */
    partnerNotifyEmail: { type: String, trim: true, lowercase: true, default: '' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

loyaltySettingsSchema.statics.getSingleton = async function getSingleton() {
  const existing = await this.findOne({ singletonKey: 'main' });
  if (existing) return existing;
  try {
    return await this.create({ singletonKey: 'main' });
  } catch (error) {
    // Two first requests raced to create it — read the winner.
    if (error?.code === 11000) return this.findOne({ singletonKey: 'main' });
    throw error;
  }
};

const LoyaltySettings = mongoose.model('LoyaltySettings', loyaltySettingsSchema);
export default LoyaltySettings;
