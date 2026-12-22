// src/routes/partners/index.js — /api/v1/partners
import { Router } from 'express';
import { getProgram } from '../../controllers/partners/applications.controller.js';
import { allowTo, optionalAuth, protectedRoutes } from '../../middlewares/auth.middleware.js';
import adminRoutes from './admin.js';
import adminContentRoutes from './adminContent.js';
import adminWorkRoutes from './adminWork.js';
import { adminKnowledge, partnerKnowledge } from './knowledge.js';
import meRoutes from './me.js';
import { withRequestMemo } from '../../services/partners/requestMemo.js';
import { settlePrStockAfter } from '../../utils/prOrders.js';

const router = Router();
router.use(withRequestMemo);

// Public
router.get('/program', optionalAuth, getProgram);

router.use(protectedRoutes);
router.use(settlePrStockAfter);
router.use(meRoutes);
router.use(partnerKnowledge);

router.use(allowTo('admin'));
router.use(adminRoutes);
router.use(adminWorkRoutes);
router.use(adminContentRoutes);
router.use(adminKnowledge);

export default router;
