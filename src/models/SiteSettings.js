// src/models/SiteSettings.js
import mongoose from 'mongoose';
import { BANNER_TEXTS, DEFAULT_AVERAGE_ORDER, bannerFields } from '../services/partners/banners.js';
import { HOW_IT_WORKS_SEED, UTILITY_BAR_PROMOS_SEED } from '../data/websiteContentDefaults.js';

/** Default counts for a fresh store; admins can add more up to the max. */
const INSTAGRAM_SLOTS = 4;
const INSTAGRAM_MAX_POSTS = 12;
const HOW_IT_WORKS_STEPS = 3;
const HOW_IT_WORKS_MAX_STEPS = 8;
const UTILITY_BAR_MAX_PROMOS = 8;

const emptyInstagramPosts = () =>
  Array.from({ length: INSTAGRAM_SLOTS }, () => ({
    image: '',
    postUrl: '',
    alt: '',
  }));

const defaultHowItWorksSteps = () =>
  HOW_IT_WORKS_SEED.steps.map((step) => ({
    ...step,
    title: step.titleEn,
    description: step.descriptionEn,
  }));

const instagramPostSchema = new mongoose.Schema(
  {
    /** Shown on the storefront (dashboard checkbox). */
    enabled: { type: Boolean, default: true },
    image: { type: String, default: '', trim: true },
    postUrl: { type: String, default: '', trim: true },
    alt: { type: String, default: '', trim: true, maxlength: 200 },
  },
  { _id: false },
);

const howItWorksStepSchema = new mongoose.Schema(
  {
    /** Shown on the storefront (dashboard checkbox). */
    enabled: { type: Boolean, default: true },
    title: { type: String, default: '', trim: true, maxlength: 120 },
    titleEn: { type: String, default: '', trim: true, maxlength: 120 },
    titleAr: { type: String, default: '', trim: true, maxlength: 120 },
    description: { type: String, default: '', trim: true, maxlength: 1000 },
    descriptionEn: { type: String, default: '', trim: true, maxlength: 1000 },
    descriptionAr: { type: String, default: '', trim: true, maxlength: 1000 },
  },
  { _id: false },
);

const utilityPromoSchema = new mongoose.Schema(
  {
    /** Shown on the storefront (dashboard checkbox). */
    enabled: { type: Boolean, default: true },
    title: { type: String, default: '', trim: true, maxlength: 120 },
    titleEn: { type: String, default: '', trim: true, maxlength: 120 },
    titleAr: { type: String, default: '', trim: true, maxlength: 120 },
    subtitle: { type: String, default: '', trim: true, maxlength: 120 },
    subtitleEn: { type: String, default: '', trim: true, maxlength: 120 },
    subtitleAr: { type: String, default: '', trim: true, maxlength: 120 },
  },
  { _id: false },
);

const defaultUtilityBarPromos = () =>
  UTILITY_BAR_PROMOS_SEED.map((promo) => ({
    ...promo,
    title: promo.titleEn,
    subtitle: promo.subtitleEn,
  }));

const seoText = (max) => ({ type: String, default: '', trim: true, maxlength: max });

/** Search texts of one fixed page (services/seo/pages.js); an empty field uses the default there. */
const seoPageSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    titleAr: seoText(120),
    titleEn: seoText(120),
    descriptionAr: seoText(320),
    descriptionEn: seoText(320),
    h1Ar: seoText(200),
    h1En: seoText(200),
  },
  { _id: false },
);

/** Texts of one partners banner, Arabic and English; empty = the store's built-in text. */
const bannerTexts = (section) =>
  Object.fromEntries(
    bannerFields(section).map((field) => [
      field,
      { type: String, default: '', trim: true, maxlength: BANNER_TEXTS[section][field.slice(0, -2)] },
    ]),
  );

const siteSettingsSchema = new mongoose.Schema(
  {
    /** Singleton guard — only one settings document. */
    singletonKey: {
      type: String,
      default: 'main',
      unique: true,
      immutable: true,
    },
    contact: {
      /** Shown on the storefront (dashboard show/hide switch). */
      enabled: { type: Boolean, default: true },
      /** Items hidden on the store: 'phone' | 'email' | 'location' | 'whatsapp'. */
      hiddenFields: { type: [String], default: [] },
      phone: { type: String, default: '080 152 111 55 17', trim: true },
      email: { type: String, default: 'contact@oxilla.com', trim: true, lowercase: true },
      location: { type: String, default: 'Texas, USA', trim: true },
      /** Local/national WhatsApp number (dashboard-editable). */
      whatsapp: { type: String, default: '', trim: true },
      /** ITU dial code without +, e.g. 20 (Egypt), 966 (Saudi). */
      whatsappDialCode: { type: String, default: '20', trim: true },
    },
    social: {
      /** Shown on the storefront (dashboard show/hide switch). */
      enabled: { type: Boolean, default: true },
      /** Networks whose icon is hidden on the store (link kept). */
      hiddenNetworks: { type: [String], default: [] },
      facebook: { type: String, default: '', trim: true },
      twitter: { type: String, default: '', trim: true },
      instagram: { type: String, default: '', trim: true },
      linkedin: { type: String, default: '', trim: true },
      youtube: { type: String, default: '', trim: true },
      tiktok: { type: String, default: '', trim: true },
    },
    /** Footer Instagram grid shown on the storefront. */
    instagramEnabled: { type: Boolean, default: true },
    /** Exactly 4 footer Instagram tiles (image + post link). */
    instagramPosts: {
      type: [instagramPostSchema],
      default: emptyInstagramPosts,
      validate: {
        validator: (posts) =>
          Array.isArray(posts) && posts.length >= 1 && posts.length <= INSTAGRAM_MAX_POSTS,
        message: `instagramPosts must contain 1–${INSTAGRAM_MAX_POSTS} items`,
      },
    },
    /** Ministry of Health certificate (image or PDF) shown from the Docs "Authenticity Seal" button. */
    healthCertificate: {
      /** Shown on the storefront (dashboard show/hide switch). */
      enabled: { type: Boolean, default: true },
      fileUrl: { type: String, default: '', trim: true },
      titleEn: { type: String, default: '', trim: true, maxlength: 120 },
      titleAr: { type: String, default: '', trim: true, maxlength: 120 },
    },
    /** Landing "How it works" section. */
    howItWorks: {
      /** Shown on the storefront (dashboard show/hide switch). */
      enabled: { type: Boolean, default: true },
      title: { type: String, default: 'How it works', trim: true, maxlength: 120 },
      titleEn: { type: String, default: 'How it works', trim: true, maxlength: 120 },
      titleAr: { type: String, default: HOW_IT_WORKS_SEED.titleAr, trim: true, maxlength: 120 },
      thumbnailImage: { type: String, default: '', trim: true },
      videoUrl: { type: String, default: '', trim: true },
      steps: {
        type: [howItWorksStepSchema],
        default: defaultHowItWorksSteps,
        validate: {
          validator: (steps) =>
            Array.isArray(steps) && steps.length >= 1 && steps.length <= HOW_IT_WORKS_MAX_STEPS,
          message: `howItWorks.steps must contain 1–${HOW_IT_WORKS_MAX_STEPS} items`,
        },
      },
    },
    /**
     * General delivery-time note shown on the order confirmation / tracking pages.
     * The courier and exact ETA are decided later from the dashboard, so the storefront
     * only promises this general window (editable here — not hard-coded in the UI).
     */
    delivery: {
      messageEn: {
        type: String,
        default: 'We usually deliver within 2–5 business days.',
        trim: true,
        maxlength: 240,
      },
      messageAr: {
        type: String,
        default: 'نوصّل عادةً خلال ٢ إلى ٥ أيام عمل.',
        trim: true,
        maxlength: 240,
      },
      minDays: { type: Number, default: 2, min: 0, max: 60 },
      maxDays: { type: Number, default: 5, min: 0, max: 60 },
    },
    seo: {
      pages: { type: [seoPageSchema], default: [] },
      /** Picture for link previews of pages that are not a product. */
      shareImage: { type: String, default: '', trim: true },
    },
    /** Ids only, never free scripts: a pasted script could read every shopper's session. */
    tracking: {
      metaPixelEnabled: { type: Boolean, default: true },
      metaPixelId: { type: String, default: '1195854766314442', trim: true },
      /** Events Manager → Test Events. Server events carry it while it is set. */
      metaTestEventCode: { type: String, default: '', trim: true },
      ga4Id: { type: String, default: '', trim: true },
      gtmId: { type: String, default: '', trim: true },
      googleVerification: { type: String, default: '', trim: true },
    },
    /** Banners of the partners programme (services/partners/banners.js): the home page band and the top of /partners. */
    partnerBanners: {
      home: {
        enabled: { type: Boolean, default: true },
        showCode: { type: Boolean, default: true },
        image: { type: String, default: '', trim: true },
        ...bannerTexts('home'),
      },
      page: {
        showCode: { type: Boolean, default: true },
        image: { type: String, default: '', trim: true },
        /** Order value the earnings calculator multiplies by, in EGP. */
        averageOrder: { type: Number, default: DEFAULT_AVERAGE_ORDER, min: 1, max: 100000 },
        ...bannerTexts('page'),
      },
    },
    /** Top utility bar — rotating promo slides (title + subtitle). */
    utilityBar: {
      /** Shown on the storefront (dashboard show/hide switch). */
      enabled: { type: Boolean, default: true },
      promos: {
        type: [utilityPromoSchema],
        default: defaultUtilityBarPromos,
        validate: {
          validator: (promos) =>
            Array.isArray(promos) &&
            promos.length >= 1 &&
            promos.length <= UTILITY_BAR_MAX_PROMOS,
          message: `utilityBar.promos must contain 1–${UTILITY_BAR_MAX_PROMOS} items`,
        },
      },
      rotateIntervalSeconds: { type: Number, default: 6, min: 3, max: 60 },
    },
  },
  { timestamps: true },
);

siteSettingsSchema.statics.INSTAGRAM_SLOTS = INSTAGRAM_SLOTS;
siteSettingsSchema.statics.INSTAGRAM_MAX_POSTS = INSTAGRAM_MAX_POSTS;
siteSettingsSchema.statics.HOW_IT_WORKS_MAX_STEPS = HOW_IT_WORKS_MAX_STEPS;
siteSettingsSchema.statics.HOW_IT_WORKS_STEPS = HOW_IT_WORKS_STEPS;
siteSettingsSchema.statics.UTILITY_BAR_MAX_PROMOS = UTILITY_BAR_MAX_PROMOS;

const normalizeInstagramPosts = (existing) => {
  const kept = (existing || []).slice(0, INSTAGRAM_MAX_POSTS);
  const posts = kept.length > 0 ? kept.map(() => ({})) : emptyInstagramPosts();
  kept.forEach((post, i) => {
    posts[i] = {
      enabled: post?.enabled !== false,
      image: post?.image ?? '',
      postUrl: post?.postUrl ?? '',
      alt: post?.alt ?? '',
    };
  });
  return posts;
};

const normalizeStep = (existing, fallback) => {
  const titleEn = (existing?.titleEn || existing?.title || fallback.titleEn || '').trim();
  const descriptionEn = (
    existing?.descriptionEn ||
    existing?.description ||
    fallback.descriptionEn ||
    ''
  ).trim();
  return {
    enabled: existing?.enabled !== false,
    title: titleEn,
    titleEn,
    titleAr: (existing?.titleAr ?? '').trim(),
    description: descriptionEn,
    descriptionEn,
    descriptionAr: (existing?.descriptionAr ?? '').trim(),
  };
};

const normalizeHowItWorks = (existing) => {
  const defaults = defaultHowItWorksSteps();
  const source =
    Array.isArray(existing?.steps) && existing.steps.length > 0
      ? existing.steps.slice(0, HOW_IT_WORKS_MAX_STEPS)
      : defaults;
  const steps = source.map((step, i) => normalizeStep(step, defaults[i] ?? {}));
  const titleEn = (existing?.titleEn || existing?.title || 'How it works').trim();
  return {
    enabled: existing?.enabled !== false,
    title: titleEn,
    titleEn,
    titleAr: (existing?.titleAr ?? '').trim(),
    thumbnailImage: existing?.thumbnailImage ?? '',
    videoUrl: existing?.videoUrl ?? '',
    steps,
  };
};

const normalizePromo = (promo) => {
  const titleEn = (promo?.titleEn || promo?.title || '').trim();
  const subtitleEn = (promo?.subtitleEn || promo?.subtitle || '').trim();
  return {
    enabled: promo?.enabled !== false,
    title: titleEn,
    titleEn,
    titleAr: (promo?.titleAr ?? '').trim(),
    subtitle: subtitleEn,
    subtitleEn,
    subtitleAr: (promo?.subtitleAr ?? '').trim(),
  };
};

const normalizeUtilityBar = (existing) => {
  const defaults = defaultUtilityBarPromos();

  if (Array.isArray(existing?.promos) && existing.promos.length > 0) {
    return {
      enabled: existing?.enabled !== false,
      promos: existing.promos.slice(0, UTILITY_BAR_MAX_PROMOS).map(normalizePromo),
      rotateIntervalSeconds: existing.rotateIntervalSeconds ?? 6,
    };
  }

  const legacyPromos = [];
  for (const key of ['default', 'shop', 'product']) {
    const promo = existing?.[key];
    if (!promo?.title?.trim() && !promo?.titleEn?.trim()) continue;
    legacyPromos.push(normalizePromo(promo));
  }

  return {
    enabled: existing?.enabled !== false,
    promos: legacyPromos.length > 0 ? legacyPromos : defaults,
    rotateIntervalSeconds: existing?.rotateIntervalSeconds ?? 6,
  };
};

const needsHowItWorksBilingualBackfill = (section) => {
  if (!section) return true;
  if (!section.titleEn && section.title) return true;
  if (!Array.isArray(section.steps) || section.steps.length < 1 || section.steps.length > HOW_IT_WORKS_MAX_STEPS) return true;
  return section.steps.some(
    (step) =>
      (!step?.titleEn && step?.title) ||
      (!step?.descriptionEn && step?.description) ||
      step?.titleEn === undefined ||
      step?.descriptionEn === undefined,
  );
};

const needsUtilityBarBilingualBackfill = (section) => {
  if (!section?.promos?.length) return true;
  return section.promos.some(
    (promo) =>
      (!promo?.titleEn && promo?.title) ||
      (!promo?.subtitleEn && promo?.subtitle) ||
      promo?.titleEn === undefined ||
      promo?.subtitleEn === undefined,
  );
};

/** Get or create the singleton settings document. */
siteSettingsSchema.statics.getSingleton = async function getSingleton() {
  let doc = await this.findOne({ singletonKey: 'main' });
  if (doc) {
    let dirty = false;

    if (doc.contact && doc.contact.whatsapp === undefined) {
      doc.contact.whatsapp = '';
      dirty = true;
    }

    if (doc.contact && !doc.contact.whatsappDialCode) {
      doc.contact.whatsappDialCode = '20';
      dirty = true;
    }

    if (
      !Array.isArray(doc.instagramPosts) ||
      doc.instagramPosts.length < 1 ||
      doc.instagramPosts.length > INSTAGRAM_MAX_POSTS
    ) {
      doc.instagramPosts = normalizeInstagramPosts(doc.instagramPosts);
      dirty = true;
    }

    if (
      !doc.howItWorks ||
      !Array.isArray(doc.howItWorks.steps) ||
      doc.howItWorks.steps.length < 1 ||
      doc.howItWorks.steps.length > HOW_IT_WORKS_MAX_STEPS ||
      needsHowItWorksBilingualBackfill(doc.howItWorks)
    ) {
      doc.howItWorks = normalizeHowItWorks(doc.howItWorks);
      dirty = true;
    }

    if (
      !doc.utilityBar?.promos ||
      !Array.isArray(doc.utilityBar.promos) ||
      doc.utilityBar.promos.length === 0 ||
      needsUtilityBarBilingualBackfill(doc.utilityBar)
    ) {
      doc.utilityBar = normalizeUtilityBar(doc.utilityBar);
      dirty = true;
    }

    if (dirty) await doc.save();
    return doc;
  }

  doc = await this.create({
    singletonKey: 'main',
    contact: {
      phone: '080 152 111 55 17',
      email: 'contact@oxilla.com',
      location: 'Texas, USA',
      whatsapp: '',
      whatsappDialCode: '20',
    },
    social: {
      facebook: 'https://facebook.com',
      twitter: 'https://twitter.com',
      instagram: 'https://instagram.com',
      linkedin: 'https://linkedin.com',
      youtube: 'https://youtube.com',
    },
    instagramPosts: emptyInstagramPosts(),
    howItWorks: normalizeHowItWorks(null),
    utilityBar: normalizeUtilityBar(null),
  });
  return doc;
};

const SiteSettings = mongoose.model('SiteSettings', siteSettingsSchema);
export default SiteSettings;
