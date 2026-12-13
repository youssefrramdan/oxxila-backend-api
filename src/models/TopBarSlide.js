// src/models/TopBarSlide.js
import mongoose from 'mongoose';

/**
 * One slide of the storefront top bar (the purple strip above the navbar).
 *  - manual:    the admin's own message + optional link / countdown.
 *  - promotion: an automatic promotion (text, countdown and visibility follow it).
 *  - offer:     a timed product offer.
 *  - coupon:    a coupon whose code is shown with a copy button.
 *  - signup:    "sign up and get N points" for guests (points come from the loyalty settings).
 * Empty texts on a linked slide fall back to text built from its source on the storefront.
 */
export const TOP_BAR_SOURCES = ['manual', 'promotion', 'offer', 'coupon', 'signup'];
export const TOP_BAR_THEMES = ['violet', 'sunset', 'midnight', 'mint', 'rose'];
export const TOP_BAR_AUDIENCES = ['all', 'guests', 'customers'];
export const TOP_BAR_LINK_TYPES = ['none', 'url', 'product', 'category', 'shop'];

const text = (max) => ({ type: String, trim: true, maxlength: max, default: '' });

const topBarSlideSchema = new mongoose.Schema(
  {
    source: { type: String, enum: TOP_BAR_SOURCES, required: true },
    ref: { type: mongoose.Schema.Types.ObjectId, default: null },
    titleAr: text(90),
    titleEn: text(90),
    subtitleAr: text(120),
    subtitleEn: text(120),
    ctaAr: text(30),
    ctaEn: text(30),
    link: {
      type: { type: String, enum: TOP_BAR_LINK_TYPES, default: 'none' },
      value: { type: String, trim: true, maxlength: 300, default: '' },
    },
    countdown: { type: Boolean, default: true },
    /** Manual slides: the countdown target and when the slide stops showing. */
    endsAt: { type: Date, default: null },
    startsAt: { type: Date, default: null },
    theme: { type: String, enum: TOP_BAR_THEMES, default: 'violet' },
    audience: { type: String, enum: TOP_BAR_AUDIENCES, default: 'all' },
    isActive: { type: Boolean, default: true },
    order: { type: Number, default: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

topBarSlideSchema.pre('validate', function check() {
  if (['promotion', 'offer', 'coupon'].includes(this.source) && !this.ref) {
    this.invalidate('ref', 'Choose what this slide shows');
  }
  if (this.source === 'manual' && !this.titleAr && !this.titleEn) {
    this.invalidate('titleAr', 'Write the message');
  }
  if (this.source === 'manual' || this.source === 'signup') this.ref = null;
  if (this.startsAt && this.endsAt && this.endsAt <= this.startsAt) {
    this.invalidate('endsAt', 'End must be after the start');
  }
});

topBarSlideSchema.index({ source: 1, ref: 1 });
topBarSlideSchema.index({ order: 1 });

const TopBarSlide = mongoose.model('TopBarSlide', topBarSlideSchema);
export default TopBarSlide;
