// src/models/ContentPage.js
import mongoose from 'mongoose';

export const CONTENT_PAGE_SLUGS = [
  'about',
  'terms',
  'privacy',
  'refund-policy',
  'shipping-policy',
];

const PAGE_SHELL_TITLES = {
  about: 'About',
  terms: 'Terms & Conditions',
  privacy: 'Privacy Policy',
  'refund-policy': 'Refund Policy',
  'shipping-policy': 'Shipping Policy',
};

const sectionItemSchema = new mongoose.Schema(
  {
    title: { type: String, default: '', trim: true, maxlength: 200 },
    description: { type: String, default: '', trim: true, maxlength: 2000 },
    // Arabic copy (storefront shows it when the language is Arabic; falls back to the English fields)
    titleAr: { type: String, default: '', trim: true, maxlength: 200 },
    descriptionAr: { type: String, default: '', trim: true, maxlength: 2000 },
  },
  { _id: false },
);

const sectionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true, maxlength: 60 },
    title: { type: String, default: '', trim: true, maxlength: 200 },
    subtitle: { type: String, default: '', trim: true, maxlength: 500 },
    body: { type: String, default: '', trim: true, maxlength: 20000 },
    items: { type: [sectionItemSchema], default: [] },
    buttonLabel: { type: String, default: '', trim: true, maxlength: 120 },
    titleAr: { type: String, default: '', trim: true, maxlength: 200 },
    subtitleAr: { type: String, default: '', trim: true, maxlength: 500 },
    bodyAr: { type: String, default: '', trim: true, maxlength: 20000 },
    buttonLabelAr: { type: String, default: '', trim: true, maxlength: 120 },
  },
  { _id: false },
);

const contentPageSchema = new mongoose.Schema(
  {
    slug: {
      type: String,
      required: true,
      unique: true,
      enum: CONTENT_PAGE_SLUGS,
      index: true,
    },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    subtitle: { type: String, default: '', trim: true, maxlength: 500 },
    titleAr: { type: String, default: '', trim: true, maxlength: 200 },
    subtitleAr: { type: String, default: '', trim: true, maxlength: 500 },
    sections: {
      type: [sectionSchema],
      default: [],
    },
    isPublished: { type: Boolean, default: true },
  },
  { timestamps: true },
);

/** Empty shells only — never overwrites seeded / admin CMS data. */
// Runs once per process: every public page request used to repeat these queries (5 sequential DB
// round-trips), which made the Docs page take seconds to load.
let defaultsPromise = null;

contentPageSchema.statics.ensureDefaults = function ensureDefaults() {
  if (!defaultsPromise) {
    defaultsPromise = (async () => {
      for (const slug of CONTENT_PAGE_SLUGS) {
        const exists = await this.exists({ slug });
        if (exists) continue;
        await this.create({
          slug,
          title: PAGE_SHELL_TITLES[slug] ?? slug,
          subtitle: '',
          sections: [],
          isPublished: true,
        });
      }
    })().catch((error) => {
      defaultsPromise = null; // retry on the next request
      throw error;
    });
  }
  return defaultsPromise;
};

contentPageSchema.statics.isValidSlug = function isValidSlug(slug) {
  return CONTENT_PAGE_SLUGS.includes(slug);
};

const ContentPage = mongoose.model('ContentPage', contentPageSchema);
export default ContentPage;
