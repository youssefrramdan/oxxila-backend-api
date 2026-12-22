// src/routes/partners/knowledge.js — the knowledge center: the partner reads it, the team reads and edits it.
import { Router } from 'express';
import { body, param, query } from 'express-validator';
import {
  createEntry, getFaqs, getHow, getMedia, getOverview, getProductPage, getSearch, getTemplates, manageEntries, manageGuides, manageHow, manageMedia,
  readAs, removeOne, reorder, saveGuide, saveHow, updateEntry, updateMedia, uploadHowPicture, uploadMedia,
} from '../../controllers/partners/knowledge.controller.js';
import { requirePartnerOrSuspended } from '../../controllers/partners/dashboard.controller.js';
import { requireActivePartner } from '../../controllers/partners/work.controller.js';
import { HOW_TOPICS } from '../../constants/howTopics.js';
import createUploader from '../../middlewares/cloudnairyMiddleware.js';
import { requirePermission } from '../../middlewares/permission.middleware.js';
import validate from '../../middlewares/validate.middleware.js';
import { KNOWLEDGE_SECTIONS, KNOWLEDGE_VISIBILITY, TEMPLATE_FORMATS } from '../../models/KnowledgeEntry.js';
import { GUIDE_LISTS } from '../../models/ProductGuide.js';
import { idParam } from '../../validators/partners.validator.js';

const reading = (router, base, guards) => {
  router.get(base, guards, getOverview);
  router.get(`${base}/faqs`, guards, getFaqs);
  router.get(`${base}/templates`, guards, getTemplates);
  router.get(`${base}/how`, guards, getHow);
  router.get(`${base}/media`, guards, getMedia);
  router.get(`${base}/search`, guards, query('q').isString().trim().isLength({ min: 1, max: 200 }), validate, getSearch);
  router.get(`${base}/products/:slug`, guards, param('slug').isString().isLength({ max: 250 }), validate, getProductPage);
};

export const partnerKnowledge = Router();
reading(partnerKnowledge, '/me/knowledge', [requirePartnerOrSuspended, requireActivePartner, readAs('partner')]);

const may = (action) => requirePermission('knowledge', action);

export const adminKnowledge = Router();
reading(adminKnowledge, '/knowledge/browse', [may('read'), readAs('team')]);

const text = (name, max, { required = false } = {}) => {
  const rule = body(name).isString().trim();
  return required ? rule.isLength({ min: 2, max }) : rule.optional().isLength({ max });
};
const visibility = body('visibility').optional().isIn(KNOWLEDGE_VISIBILITY);
const product = body('product').optional({ values: 'falsy' }).isMongoId();
const keywords = [body('keywords').optional().isArray({ max: 40 }), body('keywords.*').isString().trim().isLength({ max: 60 })];
const entryRules = (isNew) => [
  ...(isNew ? [body('kind').isIn(['faq', 'template'])] : []),
  // A question belongs to a section, a ready text to a format.
  body('section').if(body('kind').equals('faq')).isIn(KNOWLEDGE_SECTIONS),
  body('format').if(body('kind').equals('template')).isIn(TEMPLATE_FORMATS),
  body('section').optional({ values: 'null' }).isIn(KNOWLEDGE_SECTIONS),
  body('format').optional({ values: 'null' }).isIn(TEMPLATE_FORMATS),
  body('topic').optional({ values: 'null' }).isIn(HOW_TOPICS),
  product,
  text('titleAr', 200, { required: isNew }),
  text('titleEn', 200),
  text('bodyAr', 4000, { required: isNew }),
  text('bodyEn', 4000),
  ...keywords,
  body('featured').optional().isBoolean().toBoolean(),
  visibility,
  validate,
];
const ids = [body('ids').isArray({ min: 1, max: 1000 }), body('ids.*').isMongoId(), validate];

adminKnowledge.get('/knowledge/entries', may('read'), query('kind').isIn(['faq', 'template']), validate, manageEntries);
adminKnowledge.post('/knowledge/entries', may('create'), entryRules(true), createEntry);
adminKnowledge.post('/knowledge/entries/reorder', may('update'), ids, reorder('entries'));
adminKnowledge.put('/knowledge/entries/:id', may('update'), idParam, entryRules(false), updateEntry);
adminKnowledge.delete('/knowledge/entries/:id', may('delete'), idParam, removeOne('entries'));

adminKnowledge.get('/knowledge/guides', may('read'), manageGuides);
adminKnowledge.post('/knowledge/guides/reorder', may('update'), ids, reorder('guides'));
adminKnowledge.delete('/knowledge/guides/:id', may('delete'), idParam, removeOne('guides'));
adminKnowledge.put(
  '/knowledge/guides/:id',
  may('update'),
  idParam,
  text('nameAr', 80), text('nameEn', 80), text('taglineAr', 160), text('taglineEn', 160), text('summaryAr', 1500), text('summaryEn', 1500), text('routineAr', 400), text('routineEn', 400),
  ...GUIDE_LISTS.flatMap((key) => [body(key).optional().isArray({ max: 20 }), body(`${key}.*.ar`).optional().isString().isLength({ max: 400 }), body(`${key}.*.en`).optional().isString().isLength({ max: 400 })]),
  body('ingredients').optional().isArray({ max: 40 }),
  ...['nameAr', 'nameEn'].map((k) => body(`ingredients.*.${k}`).optional().isString().isLength({ max: 80 })),
  ...['textAr', 'textEn'].map((k) => body(`ingredients.*.${k}`).optional().isString().isLength({ max: 400 })),
  ...keywords,
  visibility,
  validate,
  saveGuide
);

const PICTURE_TYPES = ['jpeg', 'jpg', 'png', 'webp'];
adminKnowledge.get('/knowledge/how', may('read'), manageHow);
adminKnowledge.post('/knowledge/how/reorder', may('update'), ids, reorder('how'));
adminKnowledge.post('/knowledge/how/picture', may('update'), createUploader('oxxila/knowledge/how', { allowedFormats: PICTURE_TYPES, maxFileSizeMB: 10 }).single('image'), uploadHowPicture);
const stepPicture = (name) => [
  body(`steps.*.${name}`).optional({ values: 'null' }).isObject(),
  // Only pictures uploaded here: the address is shown to every partner.
  body(`steps.*.${name}.url`).optional().isURL({ protocols: ['https'], require_protocol: true, host_whitelist: ['res.cloudinary.com'] }),
  ...['width', 'height'].map((k) => body(`steps.*.${name}.${k}`).optional({ values: 'null' }).isInt({ min: 1, max: 30000 })),
];
adminKnowledge.put(
  '/knowledge/how/:id',
  may('update'),
  idParam,
  body('titleAr').optional().isString().trim().isLength({ min: 2, max: 120 }),
  text('titleEn', 120), text('introAr', 600), text('introEn', 600), text('exampleAr', 900), text('exampleEn', 900),
  body('steps').optional().isArray({ max: 15 }),
  body('steps.*.key').optional().isString().isLength({ max: 40 }),
  ...['titleAr', 'titleEn'].map((k) => body(`steps.*.${k}`).optional().isString().isLength({ max: 120 })),
  ...['textAr', 'textEn'].map((k) => body(`steps.*.${k}`).optional().isString().isLength({ max: 700 })),
  ...stepPicture('imageAr'),
  ...stepPicture('imageEn'),
  body('mistakes').optional().isArray({ max: 12 }),
  ...['ar', 'en'].map((k) => body(`mistakes.*.${k}`).optional().isString().isLength({ max: 400 })),
  ...keywords,
  visibility,
  validate,
  saveHow
);

const pictures = createUploader('oxxila/knowledge', { allowedFormats: PICTURE_TYPES, maxFileSizeMB: 10 }).array('images', 10);
adminKnowledge.get('/knowledge/media', may('read'), manageMedia);
adminKnowledge.post(
  '/knowledge/media',
  may('create'),
  pictures,
  product,
  text('titleAr', 110, { required: true }),
  text('titleEn', 110),
  visibility,
  body('sizes').optional().customSanitizer((v) => {
    try {
      return JSON.parse(v);
    } catch {
      return [];
    }
  }),
  body('sizes').optional().isArray({ max: 10 }),
  body('sizes.*.width').optional().isInt({ min: 1, max: 30000 }),
  body('sizes.*.height').optional().isInt({ min: 1, max: 30000 }),
  validate,
  uploadMedia
);
adminKnowledge.post('/knowledge/media/reorder', may('update'), ids, reorder('media'));
adminKnowledge.put('/knowledge/media/:id', may('update'), idParam, product, text('titleAr', 120), text('titleEn', 120), ...keywords, visibility, validate, updateMedia);
adminKnowledge.delete('/knowledge/media/:id', may('delete'), idParam, removeOne('media'));
