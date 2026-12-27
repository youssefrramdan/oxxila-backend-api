// src/controllers/settings.controller.js
import asyncHandler from 'express-async-handler';
import SiteSettings from '../models/SiteSettings.js';
import { mergedPages } from '../services/seo/meta.js';
import { SEO_PAGES, SEO_TEXT_FIELDS } from '../services/seo/pages.js';
import { applyBanners, bannersView } from '../services/partners/banners.js';
import ApiError from '../utils/apiError.js';
import sendResponse from '../utils/apiResponse.js';
import sendEmail from '../utils/email.js';
import contactMessageTemplate from '../utils/emailTemplates/contactMessageTemplate.js';
import { recordAdminActivity } from '../utils/adminActivity.js';
import { buildWhatsAppUrl } from '../utils/whatsappUrl.js';
import { parsePhoneDigits, validateWhatsAppPhone } from '../utils/phoneNumber.js';

const SOCIAL_KEYS = ['facebook', 'twitter', 'instagram', 'linkedin', 'youtube', 'tiktok'];
const CONTACT_FIELDS = ['phone', 'email', 'location', 'whatsapp'];

/** Keeps only known, unique keys from a list sent by the dashboard. */
const pickKeys = (value, allowed) => {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  return [...new Set(list.map((item) => String(item).trim()).filter((item) => allowed.includes(item)))];
};
const INSTAGRAM_MAX_POSTS = SiteSettings.INSTAGRAM_MAX_POSTS;
const HOW_IT_WORKS_MAX_STEPS = SiteSettings.HOW_IT_WORKS_MAX_STEPS;
const UTILITY_BAR_MAX_PROMOS = SiteSettings.UTILITY_BAR_MAX_PROMOS;

/** Accepts booleans and multipart text ("true" / "false"); undefined when absent. */
const parseEnabled = (value) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  return ['true', '1'].includes(String(value).trim().toLowerCase());
};

const isEnabled = (section) => section?.enabled !== false;

const toContact = (doc) => {
  const whatsapp = doc.contact?.whatsapp ?? '';
  const whatsappDialCode = doc.contact?.whatsappDialCode ?? '20';
  return {
    enabled: isEnabled(doc.contact),
    hiddenFields: pickKeys(doc.contact?.hiddenFields, CONTACT_FIELDS),
    phone: doc.contact?.phone ?? '',
    email: doc.contact?.email ?? '',
    location: doc.contact?.location ?? '',
    whatsapp,
    whatsappDialCode,
    /** Ready-to-use deep link for the WhatsApp icon (empty when number not set). */
    whatsappUrl: buildWhatsAppUrl(whatsapp, whatsappDialCode),
  };
};

const toSocial = (doc) => ({
  enabled: isEnabled(doc.social),
  hiddenNetworks: pickKeys(doc.social?.hiddenNetworks, SOCIAL_KEYS),
  facebook: doc.social?.facebook ?? '',
  twitter: doc.social?.twitter ?? '',
  instagram: doc.social?.instagram ?? '',
  linkedin: doc.social?.linkedin ?? '',
  youtube: doc.social?.youtube ?? '',
  tiktok: doc.social?.tiktok ?? '',
});

const toDelivery = (doc) => ({
  messageEn: doc.delivery?.messageEn ?? '',
  messageAr: doc.delivery?.messageAr ?? '',
  minDays: doc.delivery?.minDays ?? 2,
  maxDays: doc.delivery?.maxDays ?? 5,
});

const toSeoAdmin = (doc) => {
  const saved = new Map((doc.seo?.pages ?? []).map((row) => [row.key, row]));
  return {
    shareImage: doc.seo?.shareImage ?? '',
    pages: SEO_PAGES.map((page) => ({
      key: page.key,
      path: page.path,
      values: Object.fromEntries(SEO_TEXT_FIELDS.map((f) => [f, saved.get(page.key)?.[f] ?? ''])),
      defaults: Object.fromEntries(SEO_TEXT_FIELDS.map((f) => [f, page[f]])),
    })),
    tracking: {
      metaPixelEnabled: doc.tracking?.metaPixelEnabled !== false,
      metaPixelId: doc.tracking?.metaPixelId ?? '',
      metaTestEventCode: doc.tracking?.metaTestEventCode ?? '',
      ga4Id: doc.tracking?.ga4Id ?? '',
      gtmId: doc.tracking?.gtmId ?? '',
      googleVerification: doc.tracking?.googleVerification ?? '',
      capiConnected: Boolean(process.env.META_CAPI_TOKEN?.trim()),
    },
  };
};

const toCertificate = (doc) => ({
  enabled: isEnabled(doc.healthCertificate),
  fileUrl: doc.healthCertificate?.fileUrl ?? '',
  titleEn: doc.healthCertificate?.titleEn ?? '',
  titleAr: doc.healthCertificate?.titleAr ?? '',
});

const toInstagramPosts = (doc) =>
  (doc.instagramPosts ?? []).map((post, index) => ({
    index,
    enabled: post.enabled !== false,
    image: post.image ?? '',
    postUrl: post.postUrl ?? '',
    alt: post.alt ?? '',
  }));

const toInstagram = (doc) => ({
  enabled: doc.instagramEnabled !== false,
  posts: toInstagramPosts(doc),
});

const pickEn = (...values) => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
};

const toHowItWorks = (doc) => {
  const section = doc.howItWorks ?? {};
  const titleEn = pickEn(section.titleEn, section.title, 'How it works');
  return {
    enabled: isEnabled(section),
    title: titleEn,
    titleEn,
    titleAr: section.titleAr ?? '',
    thumbnailImage: section.thumbnailImage ?? '',
    videoUrl: section.videoUrl ?? '',
    steps: (section.steps ?? []).map((step, index) => {
      const stepTitleEn = pickEn(step.titleEn, step.title);
      const stepDescriptionEn = pickEn(step.descriptionEn, step.description);
      return {
        index,
        enabled: step.enabled !== false,
        title: stepTitleEn,
        titleEn: stepTitleEn,
        titleAr: step.titleAr ?? '',
        description: stepDescriptionEn,
        descriptionEn: stepDescriptionEn,
        descriptionAr: step.descriptionAr ?? '',
      };
    }),
  };
};

const toUtilityBar = (doc) => {
  const section = doc.utilityBar ?? {};
  return {
    enabled: isEnabled(section),
    promos: (section.promos ?? []).map((promo, index) => {
      const titleEn = pickEn(promo.titleEn, promo.title);
      const subtitleEn = pickEn(promo.subtitleEn, promo.subtitle);
      return {
        index,
        enabled: promo.enabled !== false,
        title: titleEn,
        titleEn,
        titleAr: promo.titleAr ?? '',
        subtitle: subtitleEn,
        subtitleEn,
        subtitleAr: promo.subtitleAr ?? '',
      };
    }),
    rotateIntervalSeconds: section.rotateIntervalSeconds ?? 6,
  };
};

const resolveBilingualPair = (body, enKey, arKey, legacyKey) => {
  const en =
    body?.[enKey] !== undefined && body[enKey] !== null
      ? String(body[enKey]).trim()
      : body?.[legacyKey] !== undefined && body[legacyKey] !== null
        ? String(body[legacyKey]).trim()
        : undefined;
  const ar =
    body?.[arKey] !== undefined && body[arKey] !== null
      ? String(body[arKey]).trim()
      : undefined;
  return { en, ar };
};

const toPublicSettings = (doc) => {
  const plain = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  return {
    contact: toContact(plain),
    social: toSocial(plain),
    instagramPosts: toInstagramPosts(plain),
    instagramEnabled: plain.instagramEnabled !== false,
    howItWorks: toHowItWorks(plain),
    delivery: toDelivery(plain),
    utilityBar: toUtilityBar(plain),
    certificate: toCertificate(plain),
    seoPages: mergedPages(plain).map(({ key, path, ...rest }) => ({
      key,
      path,
      ...Object.fromEntries(SEO_TEXT_FIELDS.map((f) => [f, rest[f]])),
    })),
    updatedAt: plain.updatedAt,
  };
};

/** Multer may leave nested JSON as a string when sent via multipart. */
const parseMaybeJson = (value) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
};

/** Run before Instagram validators so multipart JSON string fields become arrays. */
export const parseInstagramBody = (req, _res, next) => {
  if (req.body?.instagramPosts !== undefined) {
    req.body.instagramPosts = parseMaybeJson(req.body.instagramPosts);
  }
  if (req.body?.posts !== undefined) {
    req.body.posts = parseMaybeJson(req.body.posts);
  }
  next();
};

/** Run before How it works validators so multipart JSON string fields become arrays. */
export const parseHowItWorksBody = (req, _res, next) => {
  if (req.body?.steps !== undefined) {
    req.body.steps = parseMaybeJson(req.body.steps);
  }
  next();
};

/**
 * @desc    Get all public site settings
 * @route   GET /api/v1/settings
 * @access  Public
 */
export const getSettings = asyncHandler(async (_req, res) => {
  const settings = await SiteSettings.getSingleton();
  sendResponse(res, {
    message: 'Site settings retrieved successfully',
    data: toPublicSettings(settings),
  });
});

/**
 * @desc    Get contact info
 * @route   GET /api/v1/settings/contact
 * @access  Public
 */
export const getContactSettings = asyncHandler(async (_req, res) => {
  const settings = await SiteSettings.getSingleton();
  sendResponse(res, {
    message: 'Contact settings retrieved successfully',
    data: toContact(settings),
  });
});

/**
 * @desc    Update contact info
 * @route   PUT /api/v1/settings/contact
 * @access  Admin
 */
export const updateContactSettings = asyncHandler(async (req, res, next) => {
  const settings = await SiteSettings.getSingleton();
  const { phone, email, location, whatsapp, whatsappDialCode } = req.body;
  const enabled = parseEnabled(req.body.enabled);
  if (enabled !== undefined) settings.contact.enabled = enabled;
  if (req.body.hiddenFields !== undefined) {
    settings.contact.hiddenFields = pickKeys(req.body.hiddenFields, CONTACT_FIELDS);
  }

  if (phone !== undefined) settings.contact.phone = String(phone).trim();
  if (email !== undefined) settings.contact.email = String(email).trim().toLowerCase();
  if (location !== undefined) settings.contact.location = String(location).trim();

  const nextDialCode =
    whatsappDialCode !== undefined
      ? parsePhoneDigits(whatsappDialCode)
      : parsePhoneDigits(settings.contact.whatsappDialCode ?? '20');

  if (whatsappDialCode !== undefined) {
    if (!nextDialCode || nextDialCode.length < 1 || nextDialCode.length > 4) {
      return next(new ApiError('WhatsApp country code must be 1–4 digits', 400));
    }
    settings.contact.whatsappDialCode = nextDialCode;
  }

  if (whatsapp !== undefined) {
    const nextWhatsapp = String(whatsapp).trim();
    const check = validateWhatsAppPhone(nextWhatsapp, nextDialCode);
    if (!check.ok) return next(new ApiError(check.message, 400));
    settings.contact.whatsapp = nextWhatsapp;
  } else if (whatsappDialCode !== undefined && settings.contact.whatsapp?.trim()) {
    const check = validateWhatsAppPhone(settings.contact.whatsapp, nextDialCode);
    if (!check.ok) return next(new ApiError(check.message, 400));
  }

  settings.markModified('contact');
  await settings.save();

  recordAdminActivity(req, {
    tab: 'settings',
    action: 'update',
    resourceType: 'siteSettings',
    resourceId: 'contact',
    resourceLabel: 'Contact settings',
    summary: 'Updated contact settings',
  });

  sendResponse(res, {
    message: 'Contact settings updated successfully',
    data: toContact(settings),
  });
});

/**
 * @desc    Get social media links
 * @route   GET /api/v1/settings/social
 * @access  Public
 */
export const getSocialSettings = asyncHandler(async (_req, res) => {
  const settings = await SiteSettings.getSingleton();
  sendResponse(res, {
    message: 'Social settings retrieved successfully',
    data: toSocial(settings),
  });
});

/**
 * @desc    Update social media links
 * @route   PUT /api/v1/settings/social
 * @access  Admin
 */
export const updateSocialSettings = asyncHandler(async (req, res) => {
  const settings = await SiteSettings.getSingleton();

  const enabled = parseEnabled(req.body.enabled);
  if (enabled !== undefined) settings.social.enabled = enabled;
  if (req.body.hiddenNetworks !== undefined) {
    settings.social.hiddenNetworks = pickKeys(req.body.hiddenNetworks, SOCIAL_KEYS);
  }

  for (const key of SOCIAL_KEYS) {
    if (req.body[key] === undefined) continue;
    settings.social[key] = String(req.body[key] ?? '').trim();
  }

  settings.markModified('social');
  await settings.save();

  recordAdminActivity(req, {
    tab: 'settings',
    action: 'update',
    resourceType: 'siteSettings',
    resourceId: 'social',
    resourceLabel: 'Social settings',
    summary: 'Updated social media settings',
  });

  sendResponse(res, {
    message: 'Social settings updated successfully',
    data: toSocial(settings),
  });
});

/**
 * @desc    Get the general delivery-time message
 * @route   GET /api/v1/settings/delivery
 * @access  Public
 */
export const getDeliverySettings = asyncHandler(async (_req, res) => {
  const settings = await SiteSettings.getSingleton();
  sendResponse(res, {
    message: 'Delivery settings retrieved successfully',
    data: toDelivery(settings),
  });
});

/**
 * @desc    Update the general delivery-time message
 * @route   PUT /api/v1/settings/delivery
 * @access  Admin
 */
export const updateDeliverySettings = asyncHandler(async (req, res) => {
  const settings = await SiteSettings.getSingleton();

  for (const key of ['messageEn', 'messageAr']) {
    if (req.body[key] !== undefined) settings.delivery[key] = String(req.body[key] ?? '').trim();
  }
  for (const key of ['minDays', 'maxDays']) {
    if (req.body[key] !== undefined) settings.delivery[key] = Number(req.body[key]);
  }

  settings.markModified('delivery');
  await settings.save();

  recordAdminActivity(req, {
    tab: 'settings',
    action: 'update',
    resourceType: 'siteSettings',
    resourceId: 'delivery',
    resourceLabel: 'Delivery settings',
    summary: 'Updated delivery time message',
  });

  sendResponse(res, {
    message: 'Delivery settings updated successfully',
    data: toDelivery(settings),
  });
});

/**
 * @desc    Get the Ministry of Health certificate (file URL + optional captions)
 * @route   GET /api/v1/settings/certificate
 * @access  Public
 */
export const getCertificateSettings = asyncHandler(async (_req, res) => {
  const settings = await SiteSettings.getSingleton();
  sendResponse(res, {
    message: 'Certificate settings retrieved successfully',
    data: toCertificate(settings),
  });
});

/**
 * @desc    Update the Ministry of Health certificate
 * @route   PUT /api/v1/settings/certificate
 * @access  Admin
 *
 * Multipart: `certificateFile` (jpeg/png/webp/pdf), `titleEn`, `titleAr`, `removeFile=true` to clear.
 */
export const updateCertificateSettings = asyncHandler(async (req, res) => {
  const settings = await SiteSettings.getSingleton();
  const current = settings.healthCertificate ?? {};

  const uploaded = req.file ?? req.files?.certificateFile?.[0];
  const removeFile = req.body.removeFile === true || String(req.body.removeFile) === 'true';

  let fileUrl = current.fileUrl ?? '';
  if (uploaded?.path) fileUrl = uploaded.path;
  else if (removeFile) fileUrl = '';

  const enabled = parseEnabled(req.body.enabled);
  settings.healthCertificate = {
    enabled: enabled ?? current.enabled !== false,
    fileUrl,
    titleEn: req.body.titleEn !== undefined ? String(req.body.titleEn).trim() : (current.titleEn ?? ''),
    titleAr: req.body.titleAr !== undefined ? String(req.body.titleAr).trim() : (current.titleAr ?? ''),
  };
  settings.markModified('healthCertificate');
  await settings.save();

  recordAdminActivity(req, {
    tab: 'settings',
    action: 'update',
    resourceType: 'siteSettings',
    resourceId: 'certificate',
    resourceLabel: 'Health certificate',
    summary: uploaded?.path
      ? 'Uploaded the Ministry of Health certificate'
      : removeFile
        ? 'Removed the Ministry of Health certificate'
        : 'Updated certificate captions',
  });

  sendResponse(res, {
    message: 'Certificate settings updated successfully',
    data: toCertificate(settings),
  });
});

/**
 * @desc    Get Instagram grid posts
 * @route   GET /api/v1/settings/instagram
 * @access  Public
 */
export const getInstagramSettings = asyncHandler(async (_req, res) => {
  const settings = await SiteSettings.getSingleton();
  sendResponse(res, {
    message: 'Instagram settings retrieved successfully',
    data: toInstagram(settings),
  });
});

/**
 * @desc    Update Instagram grid (4 slots: image + postUrl + alt)
 * @route   PUT /api/v1/settings/instagram
 * @access  Admin
 *
 * Body: { posts: [{ image?, postUrl?, alt? }, ...] } length 4
 * Files (optional): instagramImage0 … instagramImage3
 */
export const updateInstagramSettings = asyncHandler(async (req, res, next) => {
  const settings = await SiteSettings.getSingleton();
  const posts = req.body.posts ?? req.body.instagramPosts;
  const enabled = parseEnabled(req.body.enabled);
  if (enabled !== undefined) settings.instagramEnabled = enabled;

  if (posts !== undefined) {
    if (!Array.isArray(posts) || posts.length < 1 || posts.length > INSTAGRAM_MAX_POSTS) {
      return next(new ApiError(`posts must contain 1–${INSTAGRAM_MAX_POSTS} items`, 400));
    }

    settings.instagramPosts = posts.map((post, index) => {
      const current = settings.instagramPosts[index] || {};
      const postEnabled = parseEnabled(post?.enabled);
      return {
        enabled: postEnabled ?? current.enabled !== false,
        // Sent as-is: tiles can be added, removed and reordered, so no positional fallback.
        image:
          post?.image !== undefined && post.image !== null
            ? String(post.image).trim()
            : current.image || '',
        postUrl:
          post?.postUrl !== undefined && post.postUrl !== null
            ? String(post.postUrl).trim()
            : current.postUrl || '',
        alt:
          post?.alt !== undefined && post.alt !== null
            ? String(post.alt).trim()
            : current.alt || '',
      };
    });
  }

  const files = req.files && typeof req.files === 'object' ? req.files : {};
  for (let index = 0; index < settings.instagramPosts.length; index += 1) {
    const uploaded = files[`instagramImage${index}`]?.[0];
    if (!uploaded?.path) continue;
    if (!settings.instagramPosts[index]) {
      settings.instagramPosts[index] = { image: '', postUrl: '', alt: '' };
    }
    settings.instagramPosts[index].image = uploaded.path;
  }

  settings.markModified('instagramPosts');
  await settings.save();

  recordAdminActivity(req, {
    tab: 'settings',
    action: 'update',
    resourceType: 'siteSettings',
    resourceId: 'instagram',
    resourceLabel: 'Instagram settings',
    summary: 'Updated Instagram grid settings',
  });

  sendResponse(res, {
    message: 'Instagram settings updated successfully',
    data: toInstagram(settings),
  });
});

/**
 * @desc    Get How it works section
 * @route   GET /api/v1/settings/how-it-works
 * @access  Public
 */
export const getHowItWorksSettings = asyncHandler(async (_req, res) => {
  const settings = await SiteSettings.getSingleton();
  sendResponse(res, {
    message: 'How it works settings retrieved successfully',
    data: toHowItWorks(settings),
  });
});

/**
 * @desc    Update How it works section
 * @route   PUT /api/v1/settings/how-it-works
 * @access  Admin
 *
 * Body: { title?, thumbnailImage?, videoUrl?, steps: [{ title?, description? }, ...] }
 * File (optional): thumbnailImage
 */
export const updateHowItWorksSettings = asyncHandler(async (req, res, next) => {
  const settings = await SiteSettings.getSingleton();
  if (!settings.howItWorks) settings.howItWorks = {};

  const enabled = parseEnabled(req.body.enabled);
  if (enabled !== undefined) settings.howItWorks.enabled = enabled;

  const titlePair = resolveBilingualPair(req.body, 'titleEn', 'titleAr', 'title');
  if (titlePair.en !== undefined) {
    settings.howItWorks.titleEn = titlePair.en;
    settings.howItWorks.title = titlePair.en;
  }
  if (titlePair.ar !== undefined) {
    settings.howItWorks.titleAr = titlePair.ar;
  }

  if (req.body.videoUrl !== undefined) {
    settings.howItWorks.videoUrl = String(req.body.videoUrl ?? '').trim();
  }
  if (req.body.thumbnailImage !== undefined && String(req.body.thumbnailImage).trim() !== '') {
    settings.howItWorks.thumbnailImage = String(req.body.thumbnailImage).trim();
  }

  if (req.body.steps !== undefined) {
    if (
      !Array.isArray(req.body.steps) ||
      req.body.steps.length < 1 ||
      req.body.steps.length > HOW_IT_WORKS_MAX_STEPS
    ) {
      return next(new ApiError(`steps must contain 1–${HOW_IT_WORKS_MAX_STEPS} items`, 400));
    }

    settings.howItWorks.steps = req.body.steps.map((step, index) => {
      const current = settings.howItWorks.steps?.[index] || {};
      const stepTitle = resolveBilingualPair(step, 'titleEn', 'titleAr', 'title');
      const stepDescription = resolveBilingualPair(
        step,
        'descriptionEn',
        'descriptionAr',
        'description',
      );
      const titleEn =
        stepTitle.en !== undefined
          ? stepTitle.en
          : pickEn(current.titleEn, current.title);
      const descriptionEn =
        stepDescription.en !== undefined
          ? stepDescription.en
          : pickEn(current.descriptionEn, current.description);
      const stepEnabled = parseEnabled(step?.enabled);
      return {
        enabled: stepEnabled ?? current.enabled !== false,
        title: titleEn,
        titleEn,
        titleAr: stepTitle.ar !== undefined ? stepTitle.ar : current.titleAr || '',
        description: descriptionEn,
        descriptionEn,
        descriptionAr:
          stepDescription.ar !== undefined
            ? stepDescription.ar
            : current.descriptionAr || '',
      };
    });
  }

  if (req.file?.path) {
    settings.howItWorks.thumbnailImage = req.file.path;
  }

  settings.markModified('howItWorks');
  await settings.save();

  recordAdminActivity(req, {
    tab: 'settings',
    action: 'update',
    resourceType: 'siteSettings',
    resourceId: 'howItWorks',
    resourceLabel: 'How it works',
    summary: 'Updated How it works section',
  });

  sendResponse(res, {
    message: 'How it works settings updated successfully',
    data: toHowItWorks(settings),
  });
});

/**
 * @desc    SEO texts and tracking ids for the dashboard
 * @route   GET /api/v1/settings/seo
 * @access  Admin
 */
export const getSeoSettings = asyncHandler(async (_req, res) => {
  const settings = await SiteSettings.getSingleton();
  sendResponse(res, { message: 'SEO settings retrieved successfully', data: toSeoAdmin(settings.toObject()) });
});

/**
 * @desc    Update SEO texts and tracking ids (only the parts sent change)
 * @route   PUT /api/v1/settings/seo
 * @access  Admin
 */
export const updateSeoSettings = asyncHandler(async (req, res) => {
  const settings = await SiteSettings.getSingleton();
  const { pages, shareImage, tracking } = req.body;

  if (pages !== undefined) {
    const rows = new Map((settings.toObject().seo?.pages ?? []).map((row) => [row.key, row]));
    for (const page of pages) {
      const row = rows.get(page.key) ?? { key: page.key };
      for (const field of SEO_TEXT_FIELDS) {
        if (page[field] !== undefined) row[field] = String(page[field] ?? '').trim();
      }
      rows.set(page.key, row);
    }
    settings.set('seo.pages', [...rows.values()]);
  }
  if (shareImage !== undefined) settings.set('seo.shareImage', String(shareImage ?? '').trim());
  if (tracking !== undefined) {
    const enabled = parseEnabled(tracking.metaPixelEnabled);
    if (enabled !== undefined) settings.set('tracking.metaPixelEnabled', enabled);
    for (const key of ['metaPixelId', 'metaTestEventCode', 'ga4Id', 'gtmId', 'googleVerification']) {
      if (tracking[key] !== undefined) settings.set(`tracking.${key}`, String(tracking[key] ?? '').trim());
    }
  }
  await settings.save();

  recordAdminActivity(req, {
    tab: 'websiteContent',
    action: 'update',
    resourceType: 'siteSettings',
    resourceId: 'seo',
    resourceLabel: 'SEO and tracking',
    summary: tracking !== undefined ? 'Updated SEO texts and tracking ids' : 'Updated SEO texts',
  });

  sendResponse(res, { message: 'SEO settings updated successfully', data: toSeoAdmin(settings.toObject()) });
});

/**
 * @desc    Get utility bar promo messages
 * @route   GET /api/v1/settings/utility-bar
 * @access  Public
 */
export const getUtilityBarSettings = asyncHandler(async (_req, res) => {
  const settings = await SiteSettings.getSingleton();
  sendResponse(res, {
    message: 'Utility bar settings retrieved successfully',
    data: toUtilityBar(settings),
  });
});

/**
 * @desc    Update utility bar promo messages
 * @route   PUT /api/v1/settings/utility-bar
 * @access  Admin
 *
 * Body: { promos: [{ title, subtitle }, ...], rotateIntervalSeconds?: number }
 */
export const updateUtilityBarSettings = asyncHandler(async (req, res, next) => {
  const settings = await SiteSettings.getSingleton();
  if (!settings.utilityBar) settings.utilityBar = { promos: [], rotateIntervalSeconds: 6 };

  const enabled = parseEnabled(req.body.enabled);
  if (enabled !== undefined) settings.utilityBar.enabled = enabled;

  if (req.body.rotateIntervalSeconds !== undefined) {
    const seconds = Number(req.body.rotateIntervalSeconds);
    if (!Number.isFinite(seconds) || seconds < 3 || seconds > 60) {
      return next(new ApiError('rotateIntervalSeconds must be between 3 and 60', 400));
    }
    settings.utilityBar.rotateIntervalSeconds = Math.round(seconds);
  }

  if (req.body.promos !== undefined) {
    if (!Array.isArray(req.body.promos)) {
      return next(new ApiError('promos must be an array', 400));
    }
    if (req.body.promos.length < 1 || req.body.promos.length > UTILITY_BAR_MAX_PROMOS) {
      return next(
        new ApiError(`promos must contain 1–${UTILITY_BAR_MAX_PROMOS} items`, 400),
      );
    }

    const promos = req.body.promos
      .map((promo) => {
        const titlePair = resolveBilingualPair(promo, 'titleEn', 'titleAr', 'title');
        const subtitlePair = resolveBilingualPair(
          promo,
          'subtitleEn',
          'subtitleAr',
          'subtitle',
        );
        const titleEn = titlePair.en ?? '';
        const subtitleEn = subtitlePair.en ?? '';
        return {
          enabled: parseEnabled(promo?.enabled) ?? true,
          title: titleEn,
          titleEn,
          titleAr: titlePair.ar ?? '',
          subtitle: subtitleEn,
          subtitleEn,
          subtitleAr: subtitlePair.ar ?? '',
        };
      })
      .filter((promo) => promo.titleEn);

    if (promos.length === 0) {
      return next(new ApiError('At least one promo with a title is required', 400));
    }

    settings.utilityBar.promos = promos;
  }

  settings.markModified('utilityBar');
  await settings.save();

  recordAdminActivity(req, {
    tab: 'websiteContent',
    action: 'update',
    resourceType: 'siteSettings',
    resourceId: 'utilityBar',
    resourceLabel: 'Utility bar',
    summary: 'Updated utility bar promo messages',
  });

  sendResponse(res, {
    message: 'Utility bar settings updated successfully',
    data: toUtilityBar(settings),
  });
});

/**
 * @desc    Banners of the partners programme (home page band, top of /partners)
 * @route   GET /api/v1/settings/partner-banners
 * @access  Public
 */
export const getPartnerBanners = asyncHandler(async (_req, res) => {
  const settings = await SiteSettings.getSingleton();
  sendResponse(res, { message: 'Partner banners retrieved successfully', data: bannersView(settings.partnerBanners) });
});

/**
 * @desc    Update them: multipart with `banners` (JSON) and optional homeImage / pageImage files
 * @route   PUT /api/v1/settings/partner-banners
 * @access  Private/Admin
 */
export const updatePartnerBanners = asyncHandler(async (req, res) => {
  const settings = await SiteSettings.getSingleton();
  settings.partnerBanners = applyBanners(settings.partnerBanners, parseMaybeJson(req.body.banners), {
    home: req.files?.homeImage?.[0]?.path,
    page: req.files?.pageImage?.[0]?.path,
  });
  await settings.save();

  recordAdminActivity(req, {
    tab: 'settings',
    action: 'update',
    resourceType: 'siteSettings',
    resourceId: 'partnerBanners',
    resourceLabel: 'Partner banners',
    summary: 'Updated the partners programme banners',
  });

  sendResponse(res, { message: 'Partner banners updated successfully', data: bannersView(settings.partnerBanners) });
});

/**
 * @desc    Send contact-form email to the configured contact inbox
 * @route   POST /api/v1/settings/contact/message
 * @access  Public
 */
export const sendContactMessage = asyncHandler(async (req, res, next) => {
  const name = String(req.body.name ?? '').trim();
  const email = String(req.body.email ?? '').trim().toLowerCase();
  const message = String(req.body.message ?? '').trim();

  const settings = await SiteSettings.getSingleton();
  const inbox =
    settings.contact?.email?.trim() ||
    process.env.SEED_ADMIN_EMAIL ||
    process.env.EMAIL_USER;

  if (!inbox) {
    return next(new ApiError('Contact inbox is not configured on the server', 503));
  }

  const { subject, html, text } = contactMessageTemplate({ name, email, message });

  try {
    await sendEmail({
      email: inbox,
      subject,
      html,
      text,
      replyTo: email,
    });
  } catch {
    return next(new ApiError('Could not send your message. Please try again later.', 500));
  }

  sendResponse(res, {
    message: 'Your message has been sent successfully',
  });
});
