// src/validators/promotion.validator.js
import { body, param } from 'express-validator';
import validate from '../middlewares/validate.middleware.js';
import { PROMOTION_TYPES, PROMOTION_SCOPES } from '../models/Promotion.js';

const ruleFields = (optional) => {
  const maybe = (chain) => (optional ? chain.optional({ values: 'null' }) : chain);
  return [
    maybe(body('type')).isIn(PROMOTION_TYPES).withMessage(`Type must be one of: ${PROMOTION_TYPES.join(', ')}`),
    maybe(body('nameEn')).isString().trim().isLength({ min: 2, max: 80 }).withMessage('English name must be 2-80 characters'),
    maybe(body('nameAr')).isString().trim().isLength({ min: 2, max: 80 }).withMessage('Arabic name must be 2-80 characters'),
    body('buyQuantity').optional({ values: 'null' }).toInt().isInt({ min: 1, max: 20 }).withMessage('Buy quantity must be 1-20'),
    body('freeQuantity').optional({ values: 'null' }).toInt().isInt({ min: 1, max: 20 }).withMessage('Free quantity must be 1-20'),
    body('minSubtotal').optional({ values: 'null' }).toFloat().isFloat({ min: 0 }).withMessage('Minimum amount must be 0 or more'),
    maybe(body('startDate')).isISO8601().withMessage('Start date must be a valid date').toDate(),
    maybe(body('endDate')).isISO8601().withMessage('End date must be a valid date').toDate(),
    body('isActive').optional().isBoolean().withMessage('isActive must be true or false').toBoolean(),
    body('showBanner').optional().isBoolean().withMessage('showBanner must be true or false').toBoolean(),
    body('discountPercent').optional({ values: 'null' }).toFloat().isFloat({ min: 1, max: 100 }).withMessage('Discount must be 1-100%'),
    body('scope').optional().isIn(PROMOTION_SCOPES).withMessage(`Scope must be one of: ${PROMOTION_SCOPES.join(', ')}`),
    body('products').optional().isArray({ max: 200 }).withMessage('Products must be a list'),
    body('products.*').optional().isMongoId().withMessage('Invalid product id'),
    body('categories').optional().isArray({ max: 100 }).withMessage('Categories must be a list'),
    body('categories.*').optional().isMongoId().withMessage('Invalid category id'),
  ];
};

export const promotionIdValidator = [param('id').isMongoId().withMessage('Invalid promotion id'), validate];
export const createPromotionValidator = [...ruleFields(false), validate];
export const updatePromotionValidator = [
  param('id').isMongoId().withMessage('Invalid promotion id'),
  ...ruleFields(true),
  validate,
];
