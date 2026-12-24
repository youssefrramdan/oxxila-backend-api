// src/routes/product.routes.js
import { Router } from 'express';
import createUploader from '../middlewares/cloudnairyMiddleware.js';
import * as products from '../controllers/product.controller.js';
import { getProductCost, setProductCost } from '../controllers/productCost.controller.js';
import * as extras from '../controllers/productExtras.controller.js';
import { protectedRoutes, allowTo, optionalAuth } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';
import {
  getRelatedProducts,
  getProductsByIdList,
} from '../controllers/recommendation.controller.js';
import {
  createProductValidator,
  updateProductValidator,
  updateProductSeoValidator,
  updateProductBundleValidator,
  updateProductCostValidator,
  updateProductVideosValidator,
  addProductVideoValidator,
  productIdParamValidator,
} from '../validators/product.validator.js';

const router = Router();

const productUpload = createUploader('oxxila/products', {
  allowedFormats: ['jpeg', 'jpg', 'png', 'webp', 'pdf'],
  maxFileSizeMB: 15,
});

const productUploadFields = productUpload.fields([
  { name: 'images', maxCount: 5 },
  { name: 'certificationImage', maxCount: 1 },
  { name: 'catalog', maxCount: 1 },
]);

router.get('/', products.getAllProducts);
router.post('/by-ids', getProductsByIdList);
router.get('/:id/related', productIdParamValidator, getRelatedProducts);
router.get('/:id', productIdParamValidator, optionalAuth, products.getProduct);

router.use(protectedRoutes, allowTo('admin'));
router.post(
  '/',
  requirePermission('products', 'create'),
  productUploadFields,
  createProductValidator,
  products.createProduct
);
router.put(
  '/:id',
  requirePermission('products', 'update'),
  productUploadFields,
  updateProductValidator,
  products.updateProduct
);
router.put(
  '/:id/seo',
  requirePermission('products', 'update'),
  updateProductSeoValidator,
  products.updateProductSeo
);
router.get('/:id/cost', requirePermission('productCosts', 'read'), productIdParamValidator, getProductCost);
router.put('/:id/cost', requirePermission('productCosts', 'update'), updateProductCostValidator, setProductCost);
router.put('/:id/bundle', requirePermission('products', 'update'), updateProductBundleValidator, extras.updateProductBundle);
router.get('/:id/videos', requirePermission('products', 'read'), productIdParamValidator, extras.getProductVideos);
router.post('/:id/videos', requirePermission('products', 'update'), addProductVideoValidator, extras.addProductVideo);
router.put('/:id/videos', requirePermission('products', 'update'), updateProductVideosValidator, extras.updateProductVideos);
router.patch(
  '/:id/best-seller',
  requirePermission('products', 'update'),
  productIdParamValidator,
  products.toggleBestSeller
);
router.delete(
  '/:id',
  requirePermission('products', 'delete'),
  productIdParamValidator,
  products.deleteProduct
);

export default router;
