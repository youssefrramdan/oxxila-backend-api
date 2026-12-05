// src/models/Promotion.js
import mongoose from 'mongoose';

/**
 * Store-wide automatic promotions (no code needed):
 *  - buyXGetY:     every (buyQuantity + freeQuantity) units in the cart → the cheapest freeQuantity are free.
 *  - freeShipping: shipping is waived when the merchandise total reaches minSubtotal.
 * Active only while isActive and startDate <= now < endDate (drives the storefront countdown).
 */
export const PROMOTION_TYPES = ['buyXGetY', 'freeShipping'];

const promotionSchema = new mongoose.Schema(
  {
    type: { type: String, enum: PROMOTION_TYPES, required: [true, 'Promotion type is required'] },
    nameEn: { type: String, trim: true, required: [true, 'English name is required'], maxlength: 80 },
    nameAr: { type: String, trim: true, required: [true, 'Arabic name is required'], maxlength: 80 },
    buyQuantity: { type: Number, min: 1, max: 20, default: null },
    freeQuantity: { type: Number, min: 1, max: 20, default: null },
    minSubtotal: { type: Number, min: 0, default: null },
    startDate: { type: Date, required: [true, 'Start date is required'] },
    endDate: { type: Date, required: [true, 'End date is required'] },
    isActive: { type: Boolean, default: true },
    /** Show it in the storefront countdown bar (it still applies in the cart when hidden). */
    showBanner: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

promotionSchema.pre('validate', function validateRule() {
  if (this.endDate && this.startDate && this.endDate <= this.startDate) {
    this.invalidate('endDate', 'End date must be after the start date');
  }
  if (this.type === 'buyXGetY') {
    if (!this.buyQuantity) this.invalidate('buyQuantity', 'Buy quantity is required');
    if (!this.freeQuantity) this.invalidate('freeQuantity', 'Free quantity is required');
    this.minSubtotal = null;
  } else if (this.type === 'freeShipping') {
    if (this.minSubtotal == null) this.invalidate('minSubtotal', 'Minimum order amount is required');
    this.buyQuantity = null;
    this.freeQuantity = null;
  }
});

promotionSchema.index({ isActive: 1, startDate: 1, endDate: 1 });

const Promotion = mongoose.model('Promotion', promotionSchema);
export default Promotion;
