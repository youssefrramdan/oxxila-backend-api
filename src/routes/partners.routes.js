// src/routes/partners.routes.js
import { Router } from 'express';
import { body, param, query } from 'express-validator';
import {
  addPartner,
  applyToProgram,
  approveApplication,
  countApplications,
  finishWelcome,
  getHubState,
  getProgram,
  getShell,
  inviteAllPartners,
  invitePartner,
  listApplications,
  listNotifications,
  lookupAccount,
  readNotifications,
  rejectApplication,
  requireOwnPassword,
  resendAccess,
} from '../controllers/partnerHub.controller.js';
import {
  hubCreate,
  hubList,
  hubPause,
  hubRanking,
  hubRemove,
  hubRoundDetail,
  hubRoundExport,
  hubRounds,
  hubUpdate,
  markWinSeen,
  myChallenge,
  myChallenges,
  myWon,
  requireChallengesTab,
} from '../controllers/partnerChallenges.controller.js';
import {
  getAccount,
  getHome,
  getLevels,
  getMoney,
  getNotification,
  markLevelSeen,
  requirePartnerOrSuspended,
  unreadCount,
  updateAccount,
  withdraw,
} from '../controllers/partnerDashboard.controller.js';
import {
  bulkSetView,
  getLevelsSettings,
  getOverview,
  getPartnerPage,
  getViewSettings,
  listDirectory,
  listMessages,
  previewAsPartner,
  previewLevels,
  previewMessage,
  reactivatePartner,
  saveLevels,
  saveViewSettings,
  sendMessage,
  setPartnerView,
  suspendPartner,
} from '../controllers/partnerAdmin.controller.js';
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
import { protectedRoutes, optionalAuth, allowTo } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';
import { rateLimit } from '../middlewares/rateLimit.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import { normalizePhone } from '../utils/phoneNumber.js';
import { HUB_FEATURE_STATES } from '../models/LoyaltySettings.js';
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
  body('partnerMinWithdrawal').optional().toFloat().isFloat({ min: 0, max: 1000000 }),
  body('partnerSelfCommission').optional().isBoolean().toBoolean(),
  body('applicationsOpen').optional().isBoolean().toBoolean(),
  body('partnerPayoutDays').optional().toInt().isInt({ min: 1, max: 30 }),
  body('reviewDays').optional().toInt().isInt({ min: 1, max: 30 }),
  body('reapplyDays').optional().toInt().isInt({ min: 0, max: 365 }),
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

const optionalText = (name, max) => body(name).optional().isString().trim().isLength({ max });

/** `emailKey`: the same address in the form store accounts are saved with (see auth.validator.js). */
const emailRules = [
  body('email').trim().isEmail().withMessage('Valid email is required').toLowerCase(),
  body('emailKey').customSanitizer((_, { req }) => req.body.email).normalizeEmail(),
];
const mobile = (name) =>
  body(name)
    .customSanitizer((v) => normalizePhone(v))
    .matches(/^01[0125]\d{8}$/)
    .withMessage('Enter an Egyptian mobile number (11 digits)');
const personName = () => body('name').isString().trim().isLength({ min: 2, max: 60 }).withMessage('Name must be 2-60 characters');

const applicationValidator = [
  personName(),
  ...emailRules,
  mobile('whatsapp'),
  body('governorate').isString().trim().isLength({ min: 2, max: 60 }).withMessage('Choose the governorate'),
  optionalText('instagram', 200),
  optionalText('facebook', 300),
  body('instagram').custom((v, { req }) => {
    if (!v && !req.body.facebook) throw new Error('Add your Instagram or your Facebook profile');
    return true;
  }),
  body('bestContent').isString().trim().isLength({ min: 4, max: 500 }).withMessage('Add a link to your best content'),
  body('locale').optional().isIn(['ar', 'en']),
  body('acceptTerms').custom((v) => v === true).withMessage('Accept the program terms'),
  validate,
];

const termsValidator = [
  body('tier').optional().isString().trim().isLength({ max: 30 }),
  body('commissionRate').optional({ values: 'null' }).toFloat().isFloat({ min: 0, max: 100 }),
  body('discountValue').optional({ values: 'null' }).toFloat().isFloat({ min: 0, max: 100 }),
  body('code').optional({ values: 'falsy' }).trim().toUpperCase().matches(/^[A-Z0-9]{3,20}$/).withMessage('The code must be 3-20 English letters or numbers'),
  body('view').optional().isIn(['full', 'sales']),
  body('notes').optional().isString().isLength({ max: 1000 }),
];

const accountValidator = [
  optionalText('instagram', 200),
  optionalText('facebook', 300),
  body('phone').optional().isString().trim().isLength({ min: 8, max: 20 }),
  body('locale').optional().isIn(['ar', 'en']),
  body('emailPrefs').optional().isObject(),
  body('emailPrefs.campaigns').optional().isBoolean().toBoolean(),
  body('emailPrefs.challenges').optional().isBoolean().toBoolean(),
  validate,
];

const levelsBody = [
  body('tiers').optional().isArray({ min: 1, max: 8 }).withMessage('Add between 1 and 8 levels'),
  body('enabled').optional().isBoolean().toBoolean(),
  validate,
];

const viewTemplate = body('view').isIn(['full', 'sales']).withMessage('Pick a template');
const audienceRules = [
  body('audience').isObject().withMessage('Choose who gets it'),
  body('audience.type').isIn(['all', 'tiers', 'ids']).withMessage('Choose who gets it'),
  body('audience.tiers').optional().isArray({ max: 8 }),
  body('audience.tiers.*').optional().isString().trim().isLength({ max: 30 }),
  body('audience.ids').optional().isArray({ max: 500 }),
  body('audience.ids.*').optional().isMongoId(),
];
const messageValidator = [
  ...audienceRules,
  body('title').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Write a title (2-120 characters)'),
  body('body').isString().trim().isLength({ min: 2, max: 2000 }).withMessage('Write the message (up to 2000 characters)'),
  body('link').optional({ values: 'falsy' }).isString().trim().matches(/^\/(?!\/)[^\s]{0,200}$/).withMessage('The link must be a page on the site, like /partners/app/money'),
  body('email').optional().isBoolean().toBoolean(),
  validate,
];

const HOUR = 60 * 60 * 1000;
// Mobile networks share one address between many people, so the per-address limits stay loose.
const applyLimit = rateLimit({ max: 20, windowMs: HOUR });
const resendLimit = [
  rateLimit({ max: 20, windowMs: HOUR }),
  rateLimit({ max: 5, windowMs: HOUR, key: (req) => String(req.body?.email || '').trim().toLowerCase() }),
];

const hubChallengeValidator = (optional) => {
  const maybe = (chain) => (optional ? chain.optional() : chain);
  return [
    maybe(body('nameAr')).isString().trim().isLength({ min: 2, max: 80 }).withMessage('Write the Arabic name'),
    maybe(body('nameEn')).isString().trim().isLength({ min: 2, max: 80 }).withMessage('Write the English name'),
    body('descAr').optional({ values: 'null' }).isString().trim().isLength({ max: 300 }),
    body('descEn').optional({ values: 'null' }).isString().trim().isLength({ max: 300 }),
    body('rules').optional().isArray({ max: 8 }).withMessage('Add up to 8 rules'),
    body('rules.*.ar').optional().isString().trim().isLength({ max: 200 }),
    body('rules.*.en').optional().isString().trim().isLength({ max: 200 }),
    maybe(body('period')).isIn(CHALLENGE_PERIODS),
    body('metric').optional().isIn(CHALLENGE_METRICS),
    maybe(body('levels')).isArray({ min: 1, max: 8 }).withMessage('Add 1 to 8 levels'),
    body('levels.*.target').optional().toFloat().isFloat({ min: 1 }),
    body('levels.*.rewardType').optional().isIn(CHALLENGE_REWARDS),
    body('levels.*.value').optional().toFloat().isFloat({ min: 0, max: 1000000 }),
    body('levels').optional().custom((levels) => {
      if (levels.some((lv) => lv.rewardType === 'boost' && Number(lv.value) > 50)) throw new Error('A boost cannot exceed 50%');
      return true;
    }),
    body('audience').optional().isIn(['all', 'some']),
    body('partners').optional().isArray({ max: 500 }),
    body('partners.*').optional().isMongoId(),
    body('startsAt').optional({ values: 'null' }).isISO8601(),
    body('endsAt').optional({ values: 'null' }).isISO8601(),
    body('isActive').optional().isBoolean().toBoolean(),
    body('sortOrder').optional().toInt().isInt(),
    validate,
  ];
};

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

// Public
router.get('/program', optionalAuth, getProgram);
router.post('/apply', applyLimit, optionalAuth, applicationValidator, applyToProgram);
router.post('/resend', resendLimit, emailRules, validate, resendAccess);

router.use(protectedRoutes);

// Any signed-in account
router.get('/hub', getHubState);

// Partner
router.use('/me', requireOwnPassword);
router.get('/me/shell', getShell);
router.post('/me/welcome', finishWelcome);
router.get('/me/notifications', listNotifications);
router.post('/me/notifications/read', readNotifications);
router.get('/me/notifications/unread', unreadCount);
router.get('/me/notifications/:id', mongoId('id'), validate, getNotification);
router.get('/me/home', requirePartnerOrSuspended, getHome);
router.post('/me/level-seen', requirePartnerOrSuspended, markLevelSeen);
router.get('/me/levels', requirePartnerOrSuspended, getLevels);
router.get('/me/money', requirePartnerOrSuspended, query('filter').optional().isIn(['all', 'onway', 'available', 'withdrawals']), validate, getMoney);
router.post(
  '/me/withdraw',
  requirePartnerOrSuspended,
  body('amount').toFloat().isFloat({ min: 1 }).withMessage('Enter an amount'),
  body('methodId').isMongoId().withMessage('Choose a payout method'),
  validate,
  withdraw
);
router.get('/me/challenges', requireChallengesTab, myChallenges);
router.get('/me/challenges/won', requireChallengesTab, query('page').optional().toInt().isInt({ min: 1 }), query('limit').optional().toInt().isInt({ min: 1, max: 50 }), validate, myWon);
router.post('/me/challenges/seen', requireChallengesTab, markWinSeen);
router.get('/me/challenges/:id', requireChallengesTab, idParam, myChallenge);
router.get('/me/account', requirePartnerOrSuspended, getAccount);
router.put('/me/account', requirePartnerOrSuspended, accountValidator, updateAccount);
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
const read = requirePermission('partners', 'read');
const update = requirePermission('partners', 'update');
const payouts = requirePermission('partnerPayouts', 'read');
const pay = requirePermission('partnerPayouts', 'update');

router.get('/applications/count', read, countApplications);
router.get('/applications', read, query('status').optional().isIn(['pending', 'approved', 'rejected', 'all']), validate, listApplications);
router.post(
  '/applications/:id/approve',
  update,
  mongoId('id'),
  termsValidator,
  validate,
  approveApplication
);
router.post(
  '/applications/:id/reject',
  update,
  mongoId('id'),
  body('reason').isString().trim().isLength({ min: 2, max: 400 }).withMessage('Write the reason'),
  optionalText('tip', 400),
  validate,
  rejectApplication
);
router.get(
  '/lookup',
  // Finds a person by mobile or email: only for the people who add partners.
  requirePermission('partners', 'create'),
  query('q').isString().trim().isLength({ min: 5, max: 160 }).withMessage('Write a mobile number or an email').toLowerCase(),
  query('qKey').customSanitizer((_, { req }) => req.query.q).if(query('q').isEmail()).normalizeEmail(),
  validate,
  lookupAccount
);
router.post(
  '/users',
  requirePermission('partners', 'create'),
  body('userId').optional().isMongoId(),
  body('name').if(body('userId').not().exists()).isString().trim().isLength({ min: 2, max: 60 }).withMessage('Name must be 2-60 characters'),
  body('email').if(body('userId').not().exists()).trim().isEmail().withMessage('Valid email is required').toLowerCase(),
  body('emailKey').customSanitizer((_, { req }) => req.body.email).if(body('email').notEmpty()).normalizeEmail(),
  body('phone').if(body('userId').not().exists()).customSanitizer((v) => normalizePhone(v)).matches(/^01[0125]\d{8}$/).withMessage('Enter an Egyptian mobile number (11 digits)'),
  termsValidator,
  validate,
  addPartner
);
router.post('/users/:id/invite', update, mongoId('id'), body('send').optional().isBoolean().toBoolean(), validate, invitePartner);
router.post('/invites', update, inviteAllPartners);

router.get('/settings', read, getSettings);
router.put('/settings', update, settingsValidator, updateSettings);

router.get('/overview', read, query('period').optional().isIn(['today', '7d', 'month', '90d']), validate, getOverview);
router.get(
  '/directory',
  read,
  query('status').optional().isIn(['active', 'suspended', 'all']),
  query('sort').optional().isIn(['sales', 'name', 'since', 'level']),
  validate,
  listDirectory
);
router.get('/users/:id/hub', read, idParam, getPartnerPage);
router.get('/users/:id/preview/:page', payouts, mongoId('id'), param('page').isIn(['home', 'money', 'levels', 'account']), validate, previewAsPartner);
router.post('/users/:id/suspend', update, mongoId('id'), body('reason').isString().trim().isLength({ min: 2, max: 300 }).withMessage('Write the reason'), validate, suspendPartner);
router.post('/users/:id/reactivate', update, idParam, reactivatePartner);
router.put(
  '/users/:id/view',
  update,
  mongoId('id'),
  body('view').optional().isIn(['full', 'sales']),
  body('tabs').optional().isObject(),
  body('tabs.*').optional({ values: 'null' }).isBoolean().toBoolean(),
  body('resetTabs').optional().isBoolean().toBoolean(),
  validate,
  setPartnerView
);

router.get('/levels', read, getLevelsSettings);
router.post('/levels/preview', update, levelsBody, previewLevels);
router.put('/levels', update, levelsBody, saveLevels);

router.get('/view-settings', read, getViewSettings);
router.put(
  '/view-settings',
  update,
  body('features').optional().isObject(),
  body('features.*').optional().isIn(HUB_FEATURE_STATES),
  body('templates').optional().isObject(),
  body('defaultView').optional().isIn(['full', 'sales']),
  body('pilotPartners').optional().isArray({ max: 500 }),
  body('pilotPartners.*').optional().isMongoId(),
  validate,
  saveViewSettings
);
router.post(
  '/view-settings/bulk',
  update,
  body('scope').isIn(['all', 'view', 'ids']),
  body('from').if(body('scope').equals('view')).isIn(['full', 'sales']),
  body('ids').if(body('scope').equals('ids')).isArray({ min: 1, max: 500 }),
  body('ids.*').optional().isMongoId(),
  viewTemplate,
  body('resetTabs').optional().isBoolean().toBoolean(),
  body('dryRun').optional().isBoolean().toBoolean(),
  validate,
  bulkSetView
);

router.get('/messages', read, listMessages);
router.post('/messages/preview', requirePermission('partners', 'create'), audienceRules, validate, previewMessage);
router.post('/messages', requirePermission('partners', 'create'), messageValidator, sendMessage);

router.get('/', read, listPartners);
router.get('/users/:id', requirePermission('customers', 'read'), idParam, getPartnerDetail);
router.put('/users/:id', update, partnerValidator, updatePartner);
router.post(
  '/users/:id/adjust',
  pay,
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

// Challenges hub (phase 3)
router.get('/challenge-hub', read, hubList);
router.post('/challenge-hub', requirePermission('partners', 'create'), hubChallengeValidator(false), hubCreate);
router.get('/challenge-hub/ranking', read, query('period').optional().isIn(CHALLENGE_PERIODS), query('challenge').optional().isMongoId(), validate, hubRanking);
router.get('/challenge-hub/rounds', read, query('challenge').optional().isMongoId(), query('period').optional().isIn(CHALLENGE_PERIODS), validate, hubRounds);
router.get('/challenge-hub/rounds/:id', read, idParam, hubRoundDetail);
router.get('/challenge-hub/rounds/:id/export', read, idParam, hubRoundExport);
router.put('/challenge-hub/:id', update, idParam, hubChallengeValidator(true), hubUpdate);
router.post('/challenge-hub/:id/pause', update, mongoId('id'), body('paused').isBoolean().toBoolean(), validate, hubPause);
router.delete('/challenge-hub/:id', requirePermission('partners', 'delete'), idParam, hubRemove);

router.get('/challenges', read, listChallenges);
router.post('/challenges', requirePermission('partners', 'create'), challengeValidator(false), createChallenge);
router.put('/challenges/:id', update, idParam, challengeValidator(true), updateChallenge);
router.delete('/challenges/:id', requirePermission('partners', 'delete'), idParam, deleteChallenge);

router.get('/withdrawals', payouts, listWithdrawals);
router.post('/withdrawals/:id/approve', pay, idParam, approveWithdrawal);
router.post(
  '/withdrawals/:id/pay',
  pay,
  idParam,
  body('reference').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Enter the transfer reference'),
  validate,
  payWithdrawal
);
router.post(
  '/withdrawals/:id/reject',
  pay,
  idParam,
  body('note').isString().trim().isLength({ min: 2, max: 300 }).withMessage('Write the reason'),
  validate,
  rejectWithdrawal
);

router.get('/reports', requirePermission('reports', 'read'), getPartnersReport);
router.get('/reports/export', requirePermission('reports', 'read'), exportPartnersReport);

export default router;
