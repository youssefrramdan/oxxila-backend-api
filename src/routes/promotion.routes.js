// src/routes/promotion.routes.js
import { Router } from 'express';
import {
  createPromotion,
  deletePromotion,
  getActivePromotionsHandler,
  getPromotion,
  getPromotions,
  updatePromotion,
} from '../controllers/promotion.controller.js';
import {
  createPromotionValidator,
  promotionIdValidator,
  updatePromotionValidator,
} from '../validators/promotion.validator.js';
import { protectedRoutes, allowTo } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';

const router = Router();

router.get('/active', getActivePromotionsHandler);

router.use(protectedRoutes, allowTo('admin'));

router.get('/', requirePermission('promotions', 'read'), getPromotions);
router.post('/', requirePermission('promotions', 'create'), createPromotionValidator, createPromotion);
router.get('/:id', requirePermission('promotions', 'read'), promotionIdValidator, getPromotion);
router.put('/:id', requirePermission('promotions', 'update'), updatePromotionValidator, updatePromotion);
router.delete('/:id', requirePermission('promotions', 'delete'), promotionIdValidator, deletePromotion);

export default router;
