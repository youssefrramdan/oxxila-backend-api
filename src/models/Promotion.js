// src/models/Promotion.js
import mongoose from 'mongoose';

/**
 * Automatic promotions (no code needed), on the whole store or on chosen products / categories:
 *  - buyXGetY:       every (buyQuantity + freeQuantity) units → the cheapest freeQuantity are free.
 *  - bundleDiscount: every (buyQuantity + freeQuantity) units → the cheapest freeQuantity are discountPercent% off.
 *  - percentOff:     discountPercent% off every unit in scope (optional minSubtotal).
 *  - freeShipping:   shipping is waived when the merchandise total reaches minSubtotal (whole store).
 * Active only while isActive and startDate <= now < endDate (drives the storefront countdown).
 */
export const PROMOTION_TYPES = ['buyXGetY', 'bundleDiscount', 'percentOff', 'freeShipping'];
export const PROMOTION_SCOPES = ['all', 'products', 'categories'];

const promotionSchema = new mongoose.Schema(
  {
    type: { type: String, enum: PROMOTION_TYPES, required: [true, 'Promotion type is required'] },
    nameEn: { type: String, trim: true, required: [true, 'English name is required'], maxlength: 80 },
    nameAr: { type: String, trim: true, required: [true, 'Arabic name is required'], maxlength: 80 },
    buyQuantity: { type: Number, min: 1, max: 20, default: null },
    freeQuantity: { type: Number, min: 1, max: 20, default: null },
    minSubtotal: { type: Number, min: 0, default: null },
    discountPercent: { type: Number, min: 1, max: 100, default: null },
    scope: { type: String, enum: PROMOTION_SCOPES, default: 'all' },
    products: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Product' }],
    categories: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Category' }],
    startDate: { type: Date, required: [true, 'Start date is required'] },
    endDate: { type: Date, required: [true, 'End date is required'] },
    isActive: { type: Boolean, default: true },
    /** Legacy: the top bar now has its own slides (TopBarSlide); kept for the one-time migration. */
    showBanner: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

promotionSchema.pre('validate', function validateRule() {
  if (this.endDate && this.startDate && this.endDate <= this.startDate) {
    this.invalidate('endDate', 'End date must be after the start date');
  }
  if (this.type === 'buyXGetY' || this.type === 'bundleDiscount') {
    if (!this.buyQuantity) this.invalidate('buyQuantity', 'Buy quantity is required');
    if (!this.freeQuantity) this.invalidate('freeQuantity', 'Discounted quantity is required');
    if (this.type === 'bundleDiscount' && !this.discountPercent) this.invalidate('discountPercent', 'Discount percent is required');
    if (this.type === 'buyXGetY') this.discountPercent = null;
    this.minSubtotal = null;
  } else if (this.type === 'percentOff') {
    if (!this.discountPercent) this.invalidate('discountPercent', 'Discount percent is required');
    this.buyQuantity = null;
    this.freeQuantity = null;
  } else if (this.type === 'freeShipping') {
    if (this.minSubtotal == null) this.invalidate('minSubtotal', 'Minimum order amount is required');
    this.buyQuantity = null;
    this.freeQuantity = null;
    this.discountPercent = null;
    this.scope = 'all';
  }
  if (this.scope === 'products' && !this.products?.length) this.invalidate('products', 'Choose at least one product');
  if (this.scope === 'categories' && !this.categories?.length) this.invalidate('categories', 'Choose at least one category');
  if (this.scope !== 'products') this.products = [];
  if (this.scope !== 'categories') this.categories = [];
});

promotionSchema.index({ isActive: 1, startDate: 1, endDate: 1 });

const Promotion = mongoose.model('Promotion', promotionSchema);
export default Promotion;
