// src/routes/reports.routes.js
import { Router } from 'express';
import {
  exportProductSalesCsv,
  exportSingleProductSalesCsv,
  getProductSalesReport,
  getSingleProductSalesReport,
} from '../controllers/reports.controller.js';
import {
  productSalesDetailExportValidator,
  productSalesDetailValidator,
  productSalesExportValidator,
  productSalesListValidator,
} from '../validators/reports.validator.js';
import {
  exportCouponsReportCsv,
  getCouponsReport,
  getPointsReport,
} from '../controllers/loyaltyReports.controller.js';
import { protectedRoutes, allowTo } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';

const router = Router();

router.use(protectedRoutes, allowTo('admin'));

router.get('/coupons/export', requirePermission('reports', 'read'), exportCouponsReportCsv);
router.get('/coupons', requirePermission('reports', 'read'), getCouponsReport);
router.get('/points', requirePermission('reports', 'read'), getPointsReport);

router.get(
  '/product-sales/export',
  requirePermission('reports', 'read'),
  productSalesExportValidator,
  exportProductSalesCsv,
);

router.get(
  '/product-sales/:productId/export',
  requirePermission('reports', 'read'),
  productSalesDetailExportValidator,
  exportSingleProductSalesCsv,
);

router.get(
  '/product-sales/:productId',
  requirePermission('reports', 'read'),
  productSalesDetailValidator,
  getSingleProductSalesReport,
);

router.get(
  '/product-sales',
  requirePermission('reports', 'read'),
  productSalesListValidator,
  getProductSalesReport,
);

export default router;
