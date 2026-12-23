// src/models/Product.js
import mongoose from 'mongoose';
import {
  syncBilingualNameOnSave,
  syncBilingualNameOnUpdate,
} from '../utils/bilingualName.js';

const seoText = (max) => ({ type: String, trim: true, maxlength: max, default: '' });

/** Search texts of one product; an empty field falls back to its name / description. */
const productSeoSchema = new mongoose.Schema(
  {
    titleAr: seoText(120),
    titleEn: seoText(120),
    descriptionAr: seoText(320),
    descriptionEn: seoText(320),
    h1Ar: seoText(200),
    h1En: seoText(200),
  },
  { _id: false }
);

const bundleItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 1, max: 20 },
  },
  { _id: false }
);

/** Videos on the product page: customers' own (ugc) or adverts (promo). The files are in the media library (MediaFile). */
const productVideoSchema = new mongoose.Schema({
  file: { type: mongoose.Schema.Types.ObjectId, ref: 'MediaFile', required: true },
  kind: { type: String, enum: ['ugc', 'promo'], default: 'ugc' },
  titleAr: { type: String, trim: true, maxlength: 120, default: '' },
  titleEn: { type: String, trim: true, maxlength: 120, default: '' },
  isVisible: { type: Boolean, default: true },
});

const productSchema = new mongoose.Schema(
  {
    nameEn: {
      type: String,
      required: [true, 'English product name is required'],
      trim: true,
      minlength: [2, 'English name must be at least 2 characters'],
      maxlength: [200, 'English name must be at most 200 characters'],
    },
    nameAr: {
      type: String,
      // Optional: storefront falls back to nameEn when Arabic is missing.
      trim: true,
      maxlength: [200, 'Arabic name must be at most 200 characters'],
      default: '',
    },
    name: {
      type: String,
      trim: true,
      maxlength: [200, 'Name must be at most 200 characters'],
    },
    slug: { type: String, unique: true, lowercase: true, index: true },
    /** Slugs this product had before: their addresses redirect (301) to the current one. */
    slugHistory: { type: [String], default: [], index: true },
    seo: { type: productSeoSchema, default: () => ({}) },
    /** Id in the Meta catalogue when it differs from ours (pixel, CAPI and feed all use it). */
    catalogId: { type: String, trim: true, maxlength: 100, default: '' },
    images: [{ type: String }],
    price: { type: Number, required: [true, 'Price is required'], min: 0 },
    priceAfterDiscount: { type: Number, min: 0, default: null },
    offerEndsAt: { type: Date, default: null },
    description: { type: String, maxlength: 2000 },
    advantages: { type: String, maxlength: 2000 },
    composition: { type: String, maxlength: 2000 },
    // Arabic counterparts. The fields above are the English copy (kept for existing data);
    // the storefront shows the Arabic text in Arabic and falls back to English when empty.
    descriptionAr: { type: String, maxlength: 2000, trim: true, default: '' },
    advantagesAr: { type: String, maxlength: 2000, trim: true, default: '' },
    compositionAr: { type: String, maxlength: 2000, trim: true, default: '' },
    stock: { type: Number, required: true, min: 0, default: 0 },
    // sold count
    soldCount: { type: Number, default: 0 },
    category: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true },
    subCategory: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'SubCategory' }],
      validate: {
        validator(value) {
          return Array.isArray(value) && value.length >= 1;
        },
        message: 'At least one subcategory is required',
      },
    },
    brand: { type: mongoose.Schema.Types.ObjectId, ref: 'Brand', default: null },
    concerns: [
      {
        type: String,
        enum: ['acne', 'pigmentation', 'sensitive-skin', 'drought', 'wrinkles', 'wide-pores'],
      },
    ],
    isSensitiveSkin: { type: Boolean, default: false },
    isBestSeller: { type: Boolean, default: false },
    isBundle: { type: Boolean, default: false },
    /** The products in the set. When filled, `stock` (and `price` with a percentage) follow them: utils/bundles.js. */
    bundleItems: { type: [bundleItemSchema], default: undefined },
    /** Percent off the parts' prices; null = the price typed for the bundle. */
    bundlePercent: { type: Number, min: 1, max: 90, default: null },
    /** What the parts cost bought one by one. */
    bundleValue: { type: Number, min: 0, default: null },
    videos: { type: [productVideoSchema], default: undefined },
    catalog: { type: String, default: null },
    certificationImage: { type: String, default: null },
    isCertified: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    views: { type: Number, default: 0 },
    ratingsAverage: { type: Number, min: 0, max: 5, default: null },
    ratingsQuantity: { type: Number, min: 0, default: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
  
);

productSchema.pre('validate', function () {
  // pre-validate (not pre-save) so legacy docs with only `name` pass `nameEn` required.
  syncBilingualNameOnSave(this);
  if (this.isModified('certificationImage')) {
    this.isCertified = !!this.certificationImage;
  }
});

productSchema.post('init', function () {
  this.$locals.savedSlug = this.slug;
});

productSchema.pre('save', function () {
  const before = this.$locals.savedSlug;
  if (this.isNew || !before || before === this.slug) return;
  this.slugHistory = [...new Set([...(this.slugHistory ?? []), before])];
  this.$locals.savedSlug = this.slug;
});

productSchema.pre('findOneAndUpdate', async function () {
  const update = this.getUpdate() || {};
  syncBilingualNameOnUpdate(update);
  const nextSlug = update.$set?.slug;
  if (nextSlug) {
    // A renamed product gets a new slug: keep the old one so shared links still work.
    const current = await this.model.findOne(this.getQuery()).select('slug').lean();
    if (current?.slug && current.slug !== nextSlug) {
      update.$addToSet = { ...(update.$addToSet ?? {}), slugHistory: current.slug };
    }
  }
  this.setUpdate(update);
});

productSchema.index({ category: 1, isActive: 1 });
productSchema.index({ nameAr: 1 });
productSchema.index({ nameEn: 1 });
productSchema.index({ subCategory: 1, isActive: 1 });
productSchema.index({ concerns: 1 });
productSchema.index({ isSensitiveSkin: 1 });
productSchema.index({ price: 1 });
productSchema.index({ 'bundleItems.product': 1 });
productSchema.index({ views: -1 });
productSchema.index({ offerEndsAt: 1 });
productSchema.index({ priceAfterDiscount: 1 });

const Product = mongoose.model('Product', productSchema);
export default Product;
