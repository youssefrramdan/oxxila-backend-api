// src/validators/product.validator.js
import { check, param } from 'express-validator';
import validate from '../middlewares/validate.middleware.js';
import { normalizeBilingualNameBody } from '../utils/bilingualName.js';

const mongoId = (p) => param(p).isMongoId().withMessage(`Invalid ${p}`);

const CONCERNS = ['acne', 'pigmentation', 'sensitive-skin', 'drought', 'wrinkles', 'wide-pores'];

const normalizeNames = (req, _res, next) => {
  req.body = normalizeBilingualNameBody(req.body);
  next();
};

/** multipart often sends one id string — normalize before array validators */
const sanitizeSubCategoryArray = (value) => {
  if (value === undefined || value === null) return value;
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    const parts = value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return parts.length ? parts : value;
  }
  return value;
};

export const createProductValidator = [
  normalizeNames,
  check('nameEn')
    .trim()
    .notEmpty()
    .withMessage('English product name is required')
    .isLength({ min: 2, max: 200 })
    .withMessage('English name must be 2-200 characters'),
  check('nameAr')
    .optional({ values: 'falsy' })
    .trim()
    .isLength({ max: 200 })
    .withMessage('Arabic name must be at most 200 characters'),
  check('name')
    .optional()
    .trim()
    .isLength({ min: 2, max: 200 })
    .withMessage('Name must be 2-200 characters'),

  check('price')
    .notEmpty()
    .withMessage('Price is required')
    .toFloat()
    .isFloat({ min: 0 })
    .withMessage('Price must be >= 0'),

  check('stock')
    .notEmpty()
    .withMessage('Stock is required')
    .toInt()
    .isInt({ min: 0 })
    .withMessage('Stock must be >= 0'),

  check('category').notEmpty().withMessage('Category is required').isMongoId().withMessage('Invalid category id'),

  check('subCategory').customSanitizer(sanitizeSubCategoryArray).isArray({ min: 1 }).withMessage('subCategory must be an array with at least one id'),

  check('subCategory.*').isMongoId().withMessage('Invalid subCategory id'),

  check('brand').optional({ values: 'null' }).isMongoId().withMessage('Invalid brand id'),

  check('concerns')
    .optional()
    .custom((value) => {
      if (value === undefined || value === null) return true;
      if (!Array.isArray(value)) return false;
      return value.every((c) => CONCERNS.includes(c));
    })
    .withMessage(`Each concern must be one of: ${CONCERNS.join(', ')}`),

  check('isSensitiveSkin').optional().isBoolean().withMessage('isSensitiveSkin must be a boolean'),
  check('isBestSeller').optional().isBoolean().withMessage('isBestSeller must be a boolean'),
  check('isBundle').optional().isBoolean().withMessage('isBundle must be a boolean'),
  check('description').optional().trim().isLength({ max: 2000 }).withMessage('description max 2000 characters'),
  check('advantages').optional().trim().isLength({ max: 2000 }).withMessage('advantages max 2000 characters'),
  check('composition').optional().trim().isLength({ max: 2000 }).withMessage('composition max 2000 characters'),
  check('descriptionAr').optional().trim().isLength({ max: 2000 }).withMessage('descriptionAr max 2000 characters'),
  check('advantagesAr').optional().trim().isLength({ max: 2000 }).withMessage('advantagesAr max 2000 characters'),
  check('compositionAr').optional().trim().isLength({ max: 2000 }).withMessage('compositionAr max 2000 characters'),
  check('isActive').optional().isBoolean().withMessage('isActive must be a boolean'),
  validate,
];

export const updateProductValidator = [
  mongoId('id'),
  normalizeNames,
  check('nameEn')
    .optional()
    .trim()
    .isLength({ min: 2, max: 200 })
    .withMessage('English name must be 2-200 characters'),
  check('nameAr')
    .optional()
    .trim()
    .isLength({ max: 200 })
    .withMessage('Arabic name must be at most 200 characters'),
  check('name')
    .optional()
    .trim()
    .isLength({ min: 2, max: 200 })
    .withMessage('Name must be 2-200 characters'),

  check('price')
    .optional({ values: 'null' })
    .toFloat()
    .isFloat({ min: 0 })
    .withMessage('price must be >= 0'),

  check('stock')
    .optional({ values: 'null' })
    .toInt()
    .isInt({ min: 0 })
    .withMessage('stock must be >= 0'),

  check('category').optional({ values: 'null' }).isMongoId().withMessage('Invalid category id'),

  check('subCategory').optional({ values: 'null' }).customSanitizer(sanitizeSubCategoryArray).isArray().withMessage('subCategory must be an array'),

  check('subCategory.*').if(check('subCategory').exists()).isMongoId().withMessage('Invalid subCategory id'),

  check('brand').optional({ values: 'null' }).isMongoId().withMessage('Invalid brand id'),

  check('concerns')
    .optional()
    .custom((value) => {
      if (value === undefined || value === null) return true;
      if (!Array.isArray(value)) return false;
      return value.every((c) => CONCERNS.includes(c));
    })
    .withMessage(`Each concern must be one of: ${CONCERNS.join(', ')}`),

  check('isSensitiveSkin').optional().isBoolean().withMessage('isSensitiveSkin must be a boolean'),
  check('isBestSeller').optional().isBoolean().withMessage('isBestSeller must be a boolean'),
  check('isBundle').optional().isBoolean().withMessage('isBundle must be a boolean'),
  check('description').optional().trim().isLength({ max: 2000 }).withMessage('description max 2000 characters'),
  check('advantages').optional().trim().isLength({ max: 2000 }).withMessage('advantages max 2000 characters'),
  check('composition').optional().trim().isLength({ max: 2000 }).withMessage('composition max 2000 characters'),
  check('descriptionAr').optional().trim().isLength({ max: 2000 }).withMessage('descriptionAr max 2000 characters'),
  check('advantagesAr').optional().trim().isLength({ max: 2000 }).withMessage('advantagesAr max 2000 characters'),
  check('compositionAr').optional().trim().isLength({ max: 2000 }).withMessage('compositionAr max 2000 characters'),
  check('isActive').optional().isBoolean().withMessage('isActive must be a boolean'),
  validate,
];

export const updateProductSeoValidator = [
  mongoId('id'),
  ...['Ar', 'En'].flatMap((lang) =>
    [['title', 120], ['description', 320], ['h1', 200]].map(([field, max]) =>
      check(`${field}${lang}`)
        .optional()
        .isString()
        .isLength({ max })
        .withMessage(`${field}${lang} must be at most ${max} characters`)
    )
  ),
  check('catalogId').optional().isString().isLength({ max: 100 }).withMessage('catalogId max 100 characters'),
  check('slugHistory').optional().isArray({ max: 50 }).withMessage('slugHistory must be a list'),
  check('slugHistory.*').isString().matches(/^[a-z0-9-]{2,200}$/i).withMessage('An old address may only have letters, numbers and -'),
  validate,
];

export const updateProductBundleValidator = [
  mongoId('id'),
  check('items').isArray({ max: 10 }).withMessage('items must be a list of up to 10 products'),
  check('items.*.product').isMongoId().withMessage('Invalid product id'),
  check('items.*.quantity').isInt({ min: 1, max: 20 }).withMessage('Quantity must be 1-20'),
  check('price').optional({ values: 'null' }).isFloat({ min: 0 }).withMessage('Price must be >= 0'),
  check('percent').optional({ values: 'falsy' }).isFloat({ min: 1, max: 90 }).withMessage('The discount must be 1-90%'),
  validate,
];

export const updateProductCostValidator = [
  mongoId('id'),
  check('cost').custom((value) => value === null || (typeof value === 'number' && value >= 0 && value <= 1_000_000)).withMessage('Cost must be a number, or null to remove it'),
  validate,
];

export const updateProductVideosValidator = [
  mongoId('id'),
  check('videos').isArray({ max: 12 }).withMessage('A product can have up to 12 videos'),
  check('videos.*.file').isMongoId().withMessage('Invalid video'),
  check('videos.*.kind').optional().isIn(['ugc', 'promo']).withMessage('Invalid video type'),
  ...['titleAr', 'titleEn'].map((key) =>
    check(`videos.*.${key}`).optional().isString().isLength({ max: 120 }).withMessage('A video title is at most 120 characters')
  ),
  check('videos.*.isVisible').optional().isBoolean(),
  validate,
];

export const addProductVideoValidator = [
  mongoId('id'),
  check('file').isMongoId().withMessage('Invalid video'),
  check('kind').optional().isIn(['ugc', 'promo']).withMessage('Invalid video type'),
  validate,
];

export const productIdParamValidator = [mongoId('id'), validate];
