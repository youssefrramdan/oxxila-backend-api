// src/routes/partners/admin.js — the team: applications, partners, levels, messages, withdrawals, reports.
import { Router } from 'express';
import { body, param, query } from 'express-validator';
import {
  bulkSetView,
  getLevelsSettings,
  getOverview,
  getPartnerPage,
  getPartnerTracking,
  getViewSettings,
  listDirectory,
  listMessages,
  getMessage,
  resendUnread,
  previewAsPartner,
  previewLevels,
  previewMessage,
  reactivatePartner,
  saveLevels,
  saveViewSettings,
  sendMessage,
  setPartnerView,
  suspendPartner,
} from '../../controllers/partners/admin.controller.js';
import { listBadAddresses, listEmails, resendFailedEmails, setContactEmail } from '../../controllers/partners/emails.controller.js';
import {
  addManyPartners,
  addPartner,
  approveApplication,
  countApplications,
  inviteAllPartners,
  invitePartner,
  listApplications,
  listCandidates,
  lookupAccount,
  rejectApplication,
} from '../../controllers/partners/applications.controller.js';
import {
  adjustPartner,
  exportPartnersReport,
  exportStatement,
  getPartnerSummary,
  getPartnersReport,
  getSettings,
  getStatement,
  listLowMargin,
  setChallengeVisibility,
  updatePartner,
  updateSettings,
} from '../../controllers/partners/money.controller.js';
import {
  approveWithdrawal,
  getReceipt,
  listWithdrawals,
  payWithdrawal,
  receiptUpload,
  rejectWithdrawal,
  setReceipt,
} from '../../controllers/partners/withdrawals.controller.js';
import { countOpenCases, decideCase, listCases } from '../../controllers/partners/risk.controller.js';
import { getAutomation, saveAutomation } from '../../controllers/partners/automation.controller.js';
import { createGroup, deleteGroup, listGroups, previewGroup, updateGroup } from '../../controllers/partners/groups.controller.js';
import { requirePermission } from '../../middlewares/permission.middleware.js';
import validate from '../../middlewares/validate.middleware.js';
import { HUB_FEATURE_STATES } from '../../models/LoyaltySettings.js';
import {
  mongoId,
  idParam,
  settingsValidator,
  statementRules,
  partnerValidator,
  optionalText,
  termsValidator,
  levelsBody,
  viewTemplate,
  audienceRules,
  automationValidator,
  groupRules,
  messageValidator,
} from '../../validators/partners.validator.js';
import { referenceKeyOf } from '../../services/partners/payouts.js';
import { listPartnerActivity } from '../../controllers/partners/activity.controller.js';
import { create, read, remove, update, payouts, pay, payOrTransfer, payoutsOrTransfers, transfer } from './guards.js';

const router = Router();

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
  body('userId').isMongoId().withMessage('Choose the store account'),
  termsValidator,
  validate,
  addPartner
);
router.get(
  '/candidates',
  requirePermission('partners', 'create'),
  query('q').optional().isString().trim().isLength({ max: 160 }),
  query('filter').optional().isIn(['all', 'buyers', 'applied']),
  query('page').optional().isInt({ min: 1 }).toInt(),
  query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
  validate,
  listCandidates
);
router.post(
  '/add-many',
  requirePermission('partners', 'create'),
  body('userIds').isArray({ min: 1, max: 50 }).withMessage('Choose 1 to 50 accounts'),
  body('userIds.*').isMongoId(),
  body('sendEmail').optional().isBoolean().toBoolean(),
  termsValidator,
  validate,
  addManyPartners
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
  query('sort').optional().isIn(['sales', 'name', 'since', 'level', 'active']),
  query('segment').optional().isIn(['all', 'selling', 'followUp', 'sleeping', 'suspended']),
  query('accounts').optional().isIn(['missing']),
  validate,
  listDirectory
);
router.get('/users/:id/hub', read, idParam, getPartnerPage);
router.get('/users/:id/tracking', read, mongoId('id'), query('days').optional().isIn(['7', '30', '90']), validate, getPartnerTracking);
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

router.get('/automation', read, getAutomation);
router.put('/automation', update, automationValidator, saveAutomation);

const groupName = body('name').isString().trim().isLength({ min: 2, max: 60 }).withMessage('Write a name (2-60 characters)');
router.get('/groups', read, listGroups);
router.post('/groups/preview', read, groupRules, validate, previewGroup);
router.post('/groups', create, groupName, groupRules, validate, createGroup);
router.put('/groups/:id', update, mongoId('id'), groupName, groupRules, validate, updateGroup);
router.delete('/groups/:id', remove, idParam, deleteGroup);

router.get('/emails', read, query('status').optional().isIn(['delivered', 'failed', 'pending']), query('batch').optional().isUUID(), query('partner').optional().isMongoId(), validate, listEmails);
router.get('/emails/addresses', read, listBadAddresses);
router.post('/emails/resend-failed', create, body('batch').if(body('ids').not().exists()).isUUID().withMessage('Choose the message'), body('ids').optional().isArray({ min: 1, max: 200 }), body('ids.*').isMongoId(), validate, resendFailedEmails);
router.put('/users/:id/contact-email', update, mongoId('id'), body('email').isString().isLength({ max: 200 }), body('allowShared').optional().isBoolean().toBoolean(), validate, setContactEmail);

router.get('/messages', read, listMessages);
router.post('/messages/preview', requirePermission('partners', 'create'), audienceRules, validate, previewMessage);
router.post('/messages', requirePermission('partners', 'create'), messageValidator, sendMessage);
router.get('/messages/:batch', read, param('batch').isUUID().withMessage('Invalid message'), validate, getMessage);
router.post('/messages/:batch/resend-unread', requirePermission('partners', 'create'), param('batch').isUUID().withMessage('Invalid message'), body('email').optional().isBoolean().toBoolean(), validate, resendUnread);

router.get('/users/:id', requirePermission('customers', 'read'), idParam, getPartnerSummary);
router.put('/users/:id', update, partnerValidator, updatePartner);
router.post(
  '/users/:id/adjust',
  pay,
  mongoId('id'),
  body('amount').toFloat().isFloat({ min: -1000000, max: 1000000 }),
  body('note').isString().trim().isLength({ min: 2, max: 200 }).withMessage('A reason is required'),
  body('requestKey').optional().isString().isLength({ min: 8, max: 64 }),
  validate,
  adjustPartner
);
router.get('/users/:id/statement', payouts, mongoId('id'), statementRules, validate, getStatement);
router.get('/users/:id/statement/export', payouts, mongoId('id'), statementRules, validate, exportStatement);
router.put(
  '/users/:id/challenges/:challengeId',
  update,
  mongoId('id'),
  mongoId('challengeId'),
  body('hidden').isBoolean().toBoolean(),
  validate,
  setChallengeVisibility
);

router.get('/low-margin', payouts, listLowMargin);
router.get('/risk/count', read, countOpenCases);
router.get('/risk', read, query('status').optional().isIn(['open', 'closed']), query('partner').optional().isMongoId(), query('page').optional().isInt({ min: 1 }), validate, listCases);
router.post(
  '/risk/:id/decide',
  pay,
  mongoId('id'),
  body('decision').isIn(['released', 'refused']),
  body('note').optional().isString().trim().isLength({ max: 300 }),
  body('note').if(body('decision').equals('refused')).isString().trim().isLength({ min: 2 }).withMessage('Write the reason'),
  validate,
  decideCase
);

router.get('/withdrawals', payoutsOrTransfers, listWithdrawals);
router.post('/withdrawals/:id/approve', pay, idParam, approveWithdrawal);
router.post(
  '/withdrawals/:id/pay',
  transfer,
  idParam,
  receiptUpload,
  body('reference').isString().trim().isLength({ max: 120 }).custom((value) => referenceKeyOf(value).length >= 2).withMessage('Enter the transfer reference'),
  validate,
  payWithdrawal
);
router.post('/withdrawals/:id/receipt', transfer, idParam, receiptUpload, setReceipt);
router.get('/withdrawals/:id/receipt', payoutsOrTransfers, idParam, getReceipt);
router.post(
  '/withdrawals/:id/reject',
  payOrTransfer,
  idParam,
  body('note').isString().trim().isLength({ min: 2, max: 300 }).withMessage('Write the reason'),
  validate,
  rejectWithdrawal
);

router.get('/reports', requirePermission('reports', 'read'), getPartnersReport);
router.get('/reports/export', requirePermission('reports', 'read'), exportPartnersReport);

/** Anyone with a part of the partners section: the controller leaves out the parts they may not read. */
router.get(
  '/activity',
  ...['tab', 'action'].map((key) => query(key).optional({ values: 'falsy' }).isAlpha()),
  ...['actor', 'resource'].map((key) => query(key).optional({ values: 'falsy' }).isMongoId()),
  ...['from', 'to'].map((key) => query(key).optional({ values: 'falsy' }).isISO8601({ strict: true }).isLength({ min: 10, max: 10 })),
  query('q').optional().isString().trim().isLength({ max: 80 }),
  query('page').optional().isInt({ min: 1, max: 10000 }),
  validate,
  listPartnerActivity
);

export default router;
