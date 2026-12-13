// src/routes/topBar.routes.js
import { Router } from 'express';
import { body, param, query } from 'express-validator';
import * as topBar from '../controllers/topBar.controller.js';
import { allowTo, protectedRoutes } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import { TOP_BAR_AUDIENCES, TOP_BAR_LINK_TYPES, TOP_BAR_SOURCES, TOP_BAR_THEMES } from '../models/TopBarSlide.js';

const router = Router();

const LINKABLE = ['promotion', 'offer', 'coupon'];
const text = (field, max) => body(field).optional().isString().trim().isLength({ max });

const slideValidator = (optional) => [
  (optional ? body('source').optional() : body('source')).isIn(TOP_BAR_SOURCES),
  body('ref').optional({ values: 'null' }).isMongoId(),
  text('titleAr', 90),
  text('titleEn', 90),
  text('subtitleAr', 120),
  text('subtitleEn', 120),
  text('ctaAr', 30),
  text('ctaEn', 30),
  body('link.type').optional().isIn(TOP_BAR_LINK_TYPES),
  body('link.value').optional().isString().trim().isLength({ max: 300 }),
  body('link').custom((link) => {
    if (link?.type === 'url' && link.value && !/^(https?:\/\/|\/)/.test(link.value)) {
      throw new Error('The link must start with / or https://');
    }
    return true;
  }),
  body('countdown').optional().isBoolean().toBoolean(),
  body('endsAt').optional({ values: 'null' }).isISO8601().toDate(),
  body('startsAt').optional({ values: 'null' }).isISO8601().toDate(),
  body('theme').optional().isIn(TOP_BAR_THEMES),
  body('audience').optional().isIn(TOP_BAR_AUDIENCES),
  body('isActive').optional().isBoolean().toBoolean(),
  validate,
];

router.get('/', topBar.getPublicTopBar);

router.use(protectedRoutes, allowTo('admin'));
router.get('/manage', requirePermission('promotions', 'read'), topBar.getAdminTopBar);
router.put(
  '/settings',
  requirePermission('promotions', 'update'),
  body('enabled').optional().isBoolean().toBoolean(),
  body('rotateSeconds').optional().toInt().isInt({ min: 3, max: 20 }),
  body('dismissible').optional().isBoolean().toBoolean(),
  validate,
  topBar.updateTopBarSettings
);
router.put(
  '/reorder',
  requirePermission('promotions', 'update'),
  body('ids').isArray({ max: 100 }),
  body('ids.*').isMongoId(),
  validate,
  topBar.reorderSlides
);
router.get('/links', requirePermission('promotions', 'read'), query('source').optional().isIn(LINKABLE), validate, topBar.getLinkedRefs);
router.put(
  '/links',
  requirePermission('promotions', 'update'),
  body('source').isIn(LINKABLE),
  body('ref').isMongoId(),
  body('show').isBoolean().toBoolean(),
  validate,
  topBar.setLinked
);
router.post('/slides', requirePermission('promotions', 'create'), slideValidator(false), topBar.createSlide);
router.put('/slides/:id', requirePermission('promotions', 'update'), param('id').isMongoId(), slideValidator(true), topBar.updateSlide);
router.delete('/slides/:id', requirePermission('promotions', 'delete'), param('id').isMongoId(), validate, topBar.deleteSlide);

export default router;
