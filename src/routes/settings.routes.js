// src/routes/settings.routes.js
import { Router } from 'express';
import createUploader from '../middlewares/cloudnairyMiddleware.js';
import { protectedRoutes, allowTo } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';
import {
  getSettings,
  getContactSettings,
  updateContactSettings,
  getSocialSettings,
  updateSocialSettings,
  getInstagramSettings,
  updateInstagramSettings,
  getCertificateSettings,
  updateCertificateSettings,
  getDeliverySettings,
  updateDeliverySettings,
  getHowItWorksSettings,
  updateHowItWorksSettings,
  getUtilityBarSettings,
  updateUtilityBarSettings,
  getPartnerBanners,
  updatePartnerBanners,
  getSeoSettings,
  updateSeoSettings,
  sendContactMessage,
  parseInstagramBody,
  parseHowItWorksBody,
} from '../controllers/settings.controller.js';
import {
  updateContactSettingsValidator,
  updateSocialSettingsValidator,
  updateInstagramSettingsValidator,
  updateCertificateSettingsValidator,
  updateDeliverySettingsValidator,
  updateHowItWorksSettingsValidator,
  updateUtilityBarSettingsValidator,
  updateSeoSettingsValidator,
  sendContactMessageValidator,
} from '../validators/settings.validator.js';
import SiteSettings from '../models/SiteSettings.js';

const router = Router();

const instagramUpload = createUploader('oxxila/settings/instagram', {
  allowedFormats: ['jpeg', 'jpg', 'png', 'webp'],
  maxFileSizeMB: 10,
});

const certificateUpload = createUploader('oxxila/settings/certificate', {
  allowedFormats: ['jpeg', 'jpg', 'png', 'webp', 'pdf'],
  maxFileSizeMB: 15,
});

const howItWorksUpload = createUploader('oxxila/settings/how-it-works', {
  allowedFormats: ['jpeg', 'jpg', 'png', 'webp'],
  maxFileSizeMB: 10,
});

const partnerBannersUpload = createUploader('oxxila/settings/partner-banners', {
  allowedFormats: ['jpeg', 'jpg', 'png', 'webp'],
  maxFileSizeMB: 10,
});

const instagramImageFields = Array.from(
  { length: SiteSettings.INSTAGRAM_MAX_POSTS },
  (_, index) => ({ name: `instagramImage${index}`, maxCount: 1 }),
);

// Full bundle (storefront convenience)
router.get('/', getSettings);

// Contact info
router.get('/contact', getContactSettings);
router.put(
  '/contact',
  protectedRoutes,
  allowTo('admin'),
  requirePermission('websiteContent', 'update'),
  updateContactSettingsValidator,
  updateContactSettings,
);

// Contact form → email
router.post('/contact/message', sendContactMessageValidator, sendContactMessage);

// Social links
router.get('/social', getSocialSettings);
router.put(
  '/social',
  protectedRoutes,
  allowTo('admin'),
  requirePermission('websiteContent', 'update'),
  updateSocialSettingsValidator,
  updateSocialSettings,
);

// General delivery-time note (order confirmation / tracking)
router.get('/delivery', getDeliverySettings);
router.put(
  '/delivery',
  protectedRoutes,
  allowTo('admin'),
  requirePermission('settings', 'update'),
  updateDeliverySettingsValidator,
  updateDeliverySettings,
);

// Ministry of Health certificate
router.get('/certificate', getCertificateSettings);
router.put(
  '/certificate',
  protectedRoutes,
  allowTo('admin'),
  requirePermission('websiteContent', 'update'),
  certificateUpload.single('certificateFile'),
  updateCertificateSettingsValidator,
  updateCertificateSettings,
);

// Instagram grid
router.get('/instagram', getInstagramSettings)
router.put(
  '/instagram',
  protectedRoutes,
  allowTo('admin'),
  requirePermission('websiteContent', 'update'),
  instagramUpload.fields(instagramImageFields),
  parseInstagramBody,
  updateInstagramSettingsValidator,
  updateInstagramSettings,
);

// How it works section
router.get('/how-it-works', getHowItWorksSettings);
router.put(
  '/how-it-works',
  protectedRoutes,
  allowTo('admin'),
  requirePermission('websiteContent', 'update'),
  howItWorksUpload.single('thumbnailImage'),
  parseHowItWorksBody,
  updateHowItWorksSettingsValidator,
  updateHowItWorksSettings,
);

// Search texts and tracking ids
router.get('/seo', protectedRoutes, allowTo('admin'), requirePermission('websiteContent', 'read'), getSeoSettings);
router.put(
  '/seo',
  protectedRoutes,
  allowTo('admin'),
  requirePermission('websiteContent', 'update'),
  updateSeoSettingsValidator,
  updateSeoSettings,
);

// Utility bar promo strip
router.get('/utility-bar', getUtilityBarSettings);
router.put(
  '/utility-bar',
  protectedRoutes,
  allowTo('admin'),
  requirePermission('websiteContent', 'update'),
  updateUtilityBarSettingsValidator,
  updateUtilityBarSettings,
);

// Partners programme banners
router.get('/partner-banners', getPartnerBanners);
router.put(
  '/partner-banners',
  protectedRoutes,
  allowTo('admin'),
  requirePermission('websiteContent', 'update'),
  partnerBannersUpload.fields([
    { name: 'homeImage', maxCount: 1 },
    { name: 'pageImage', maxCount: 1 },
  ]),
  updatePartnerBanners,
);

export default router;
