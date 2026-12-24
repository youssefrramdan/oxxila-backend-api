// src/routes/loyalty.routes.js
import { Router } from 'express';
import { body, param } from 'express-validator';
import {
  adjustUserPoints,
  countInviteCart,
  countInviteVisit,
  createReward,
  deleteReward,
  getInvite,
  getSignupPerks,
  getMyLoyalty,
  getMySummary,
  getSettings,
  getUserLoyalty,
  listRewards,
  markTourSeen,
  redeemMyReward,
  setCodeDiscount,
  updateReward,
  updateSettings,
} from '../controllers/loyalty.controller.js';
import { protectedRoutes, allowTo } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';
import { rateLimit } from '../middlewares/rateLimit.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import { cleanVisitor } from '../services/partners/attribution.js';
import { REWARD_TYPES } from '../models/Reward.js';

const router = Router();

const idParam = [param('id').isMongoId().withMessage('Invalid id'), validate];
const nonNegative = (field) => body(field).optional().toFloat().isFloat({ min: 0 }).withMessage(`${field} must be 0 or more`);
const settingsValidator = [
  body('enabled').optional().isBoolean().toBoolean(),
  body('referralDiscountType').optional().isIn(['percentage', 'fixed']),
  nonNegative('referralDiscountValue'),
  nonNegative('referralMinOrder'),
  ...['firstOrderPoints', 'repeatCustomerPoints', 'selfUsePoints', 'ownPurchasePoints', 'signupBonusPoints'].map(
    (field) => body(field).optional().toInt().isInt({ min: 0, max: 100000 }).withMessage(`${field} must be 0-100000`)
  ),
  body('referralDiscountValue').custom((value, { req }) => {
    if (req.body.referralDiscountType === 'percentage' && Number(value) > 100) {
      throw new Error('Percentage cannot exceed 100');
    }
    return true;
  }),
  validate,
];
const rewardValidator = (optional) => {
  const maybe = (chain) => (optional ? chain.optional() : chain);
  return [
    maybe(body('nameEn')).isString().trim().isLength({ min: 2, max: 80 }),
    maybe(body('nameAr')).isString().trim().isLength({ min: 2, max: 80 }),
    maybe(body('type')).isIn(REWARD_TYPES),
    maybe(body('pointsCost')).toInt().isInt({ min: 1, max: 1000000 }),
    nonNegative('value'),
    nonNegative('minOrderAmount'),
    body('validityDays').optional().toInt().isInt({ min: 1, max: 365 }),
    body('product').optional({ values: 'null' }).isMongoId(),
    body('isActive').optional().isBoolean().toBoolean(),
    body('sortOrder').optional().toInt().isInt(),
    body('audience').optional().isIn(['all', 'partners']),
    validate,
  ];
};

// Public
router.get('/perks', getSignupPerks);
router.get('/invite/:code', param('code').isLength({ min: 3, max: 20 }), validate, getInvite);
// Phones on one mobile network share an address, so the limit per address is loose and the one per visitor is tight.
const visitLimits = [
  rateLimit({ max: 400, windowMs: 60 * 60 * 1000 }),
  rateLimit({ max: 40, windowMs: 60 * 60 * 1000, key: (req) => cleanVisitor(req.body?.visitor) ?? req.ip }),
];
router.post('/invite/cart', ...visitLimits, countInviteCart);
router.post('/invite/:code/visit', ...visitLimits, param('code').isLength({ min: 3, max: 20 }), validate, countInviteVisit);

router.use(protectedRoutes);

// Customer
router.get('/me/summary', getMySummary);
router.get('/me', getMyLoyalty);
router.patch('/me/onboarding', markTourSeen);
router.post('/rewards/:id/redeem', idParam, redeemMyReward);

// Admin
router.use(allowTo('admin'));
router.get('/settings', requirePermission('loyalty', 'read'), getSettings);
router.put('/settings', requirePermission('loyalty', 'update'), settingsValidator, updateSettings);
router.get('/rewards', requirePermission('loyalty', 'read'), listRewards);
router.post('/rewards', requirePermission('loyalty', 'create'), rewardValidator(false), createReward);
router.put('/rewards/:id', requirePermission('loyalty', 'update'), idParam, rewardValidator(true), updateReward);
router.delete('/rewards/:id', requirePermission('loyalty', 'delete'), idParam, deleteReward);
router.get('/users/:id', requirePermission('customers', 'read'), idParam, getUserLoyalty);
router.put(
  '/users/:id/code-discount',
  requirePermission('loyalty', 'update'),
  param('id').isMongoId().withMessage('Invalid id'),
  body('value').optional({ values: 'null' }).toFloat().isFloat({ min: 1, max: 100 }).withMessage('Write a number from 1 to 100'),
  validate,
  setCodeDiscount
);
router.post('/users/:id/adjust', requirePermission('loyalty', 'update'), idParam, adjustUserPoints);

export default router;
