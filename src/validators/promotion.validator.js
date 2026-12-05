// src/validators/promotion.validator.js
import { body, param } from 'express-validator';
import validate from '../middlewares/validate.middleware.js';
import { PROMOTION_TYPES } from '../models/Promotion.js';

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
  ];
};

export const promotionIdValidator = [param('id').isMongoId().withMessage('Invalid promotion id'), validate];
export const createPromotionValidator = [...ruleFields(false), validate];
export const updatePromotionValidator = [
  param('id').isMongoId().withMessage('Invalid promotion id'),
  ...ruleFields(true),
  validate,
];
