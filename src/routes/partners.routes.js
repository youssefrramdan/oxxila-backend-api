// src/routes/partners.routes.js
import { Router } from 'express';
import { body, param } from 'express-validator';
import {
  addPayoutMethod,
  adjustPartner,
  approveWithdrawal,
  cancelMyWithdrawal,
  createChallenge,
  deleteChallenge,
  exportPartnersReport,
  getMyPartner,
  getPartnerDetail,
  getPartnersReport,
  getSettings,
  listChallenges,
  listPartners,
  listWithdrawals,
  payWithdrawal,
  rejectWithdrawal,
  removePayoutMethod,
  requestWithdrawal,
  setChallengeVisibility,
  updateChallenge,
  updatePartner,
  updateSettings,
} from '../controllers/partners.controller.js';
import { protectedRoutes, allowTo } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import { CHALLENGE_METRICS, CHALLENGE_PERIODS, CHALLENGE_REWARDS } from '../models/PartnerChallenge.js';

const router = Router();
const mongoId = (name) => param(name).isMongoId().withMessage(`Invalid ${name}`);
const idParam = [mongoId('id'), validate];

const payoutValidator = [
  body('type').isIn(['wallet', 'instapay', 'bank']).withMessage('Pick a payout type'),
  body('account').isString().trim().isLength({ min: 4, max: 60 }).withMessage('Enter the number or account'),
  body('account').custom((value, { req }) => {
    if (req.body.type === 'wallet' && !/^01[0125]\d{8}$/.test(String(value).replace(/\s/g, ''))) {
      throw new Error('Enter an Egyptian mobile number (11 digits)');
    }
    return true;
  }),
  body('holderName').optional().isString().trim().isLength({ max: 100 }),
  body('bankName').optional().isString().trim().isLength({ max: 100 }),
  body('provider').optional().isString().trim().isLength({ max: 60 }),
  body('holderName').custom((value, { req }) => {
    if (req.body.type === 'bank' && (!value || !req.body.bankName)) throw new Error('Bank transfers need the bank and the account holder name');
    return true;
  }),
  validate,
];

const settingsValidator = [
  body('partnerCommissionRate').optional().toFloat().isFloat({ min: 0, max: 100 }),
  body('partnerHoldDays').optional().toInt().isInt({ min: 0, max: 90 }),
  body('partnerMinWithdrawal').optional().toFloat().isFloat({ min: 0, max: 1000000 }),
  body('partnerSelfCommission').optional().isBoolean().toBoolean(),
  body('partnerNotifyEmail').optional({ values: 'falsy' }).isEmail(),
  validate,
];

const partnerValidator = [
  mongoId('id'),
  body('isPartner').optional().isBoolean().toBoolean(),
  body('commissionRate').optional({ values: 'null' }).toFloat().isFloat({ min: 0, max: 100 }),
  body('discountValue').optional({ values: 'null' }).toFloat().isFloat({ min: 0, max: 100 }),
  body('notes').optional().isString().isLength({ max: 1000 }),
  validate,
];

const challengeValidator = (optional) => {
  const maybe = (chain) => (optional ? chain.optional() : chain);
  return [
    maybe(body('nameAr')).isString().trim().isLength({ min: 2, max: 80 }),
    maybe(body('nameEn')).isString().trim().isLength({ min: 2, max: 80 }),
    maybe(body('period')).isIn(CHALLENGE_PERIODS),
    body('metric').optional().isIn(CHALLENGE_METRICS),
    maybe(body('levels')).isArray({ min: 1, max: 8 }),
    body('levels.*.target').optional().toFloat().isFloat({ min: 1 }),
    body('levels.*.rewardType').optional().isIn(CHALLENGE_REWARDS),
    body('levels.*.value').optional().toFloat().isFloat({ min: 0, max: 1000000 }),
    body('levels').optional().custom((levels) => {
      if (levels.some((lv) => lv.rewardType === 'boost' && Number(lv.value) > 50)) throw new Error('A boost cannot exceed 50%');
      return true;
    }),
    body('audience').optional().isIn(['all', 'some']),
    body('partners').optional().isArray(),
    body('partners.*').optional().isMongoId(),
    body('startsAt').optional({ values: 'null' }).isISO8601(),
    body('endsAt').optional({ values: 'null' }).isISO8601(),
    body('isActive').optional().isBoolean().toBoolean(),
    body('sortOrder').optional().toInt().isInt(),
    validate,
  ];
};

router.use(protectedRoutes);

// Partner
router.get('/me', getMyPartner);
router.post('/me/payout-methods', payoutValidator, addPayoutMethod);
router.delete('/me/payout-methods/:methodId', mongoId('methodId'), validate, removePayoutMethod);
router.post(
  '/me/withdrawals',
  body('amount').toFloat().isFloat({ min: 1 }).withMessage('Enter an amount'),
  body('methodId').isMongoId().withMessage('Choose a payout method'),
  validate,
  requestWithdrawal
);
router.delete('/me/withdrawals/:id', idParam, cancelMyWithdrawal);

// Admin
router.use(allowTo('admin'));
const read = requirePermission('loyalty', 'read');
const update = requirePermission('loyalty', 'update');

router.get('/settings', read, getSettings);
router.put('/settings', update, settingsValidator, updateSettings);

router.get('/', read, listPartners);
router.get('/users/:id', requirePermission('customers', 'read'), idParam, getPartnerDetail);
router.put('/users/:id', update, partnerValidator, updatePartner);
router.post(
  '/users/:id/adjust',
  update,
  mongoId('id'),
  body('amount').toFloat().isFloat({ min: -1000000, max: 1000000 }),
  body('note').isString().trim().isLength({ min: 2, max: 200 }).withMessage('A reason is required'),
  validate,
  adjustPartner
);
router.put(
  '/users/:id/challenges/:challengeId',
  update,
  mongoId('id'),
  mongoId('challengeId'),
  body('hidden').isBoolean().toBoolean(),
  validate,
  setChallengeVisibility
);

router.get('/challenges', read, listChallenges);
router.post('/challenges', requirePermission('loyalty', 'create'), challengeValidator(false), createChallenge);
router.put('/challenges/:id', update, idParam, challengeValidator(true), updateChallenge);
router.delete('/challenges/:id', requirePermission('loyalty', 'delete'), idParam, deleteChallenge);

router.get('/withdrawals', read, listWithdrawals);
router.post('/withdrawals/:id/approve', update, idParam, approveWithdrawal);
router.post(
  '/withdrawals/:id/pay',
  update,
  idParam,
  body('reference').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Enter the transfer reference'),
  validate,
  payWithdrawal
);
router.post(
  '/withdrawals/:id/reject',
  update,
  idParam,
  body('note').isString().trim().isLength({ min: 2, max: 300 }).withMessage('Write the reason'),
  validate,
  rejectWithdrawal
);

router.get('/reports', requirePermission('reports', 'read'), getPartnersReport);
router.get('/reports/export', requirePermission('reports', 'read'), exportPartnersReport);

export default router;
