// src/routes/partners/me.js — a signed-in account: applying, and the partner's own dashboard (/me).
import { Router } from 'express';
import { body, query } from 'express-validator';
import {
  applyToProgram,
  updateApplication,
  finishWelcome,
  getHubState,
  getShell,
  listNotifications,
  readNotifications,
  saveTours,
} from '../../controllers/partners/applications.controller.js';
import {
  markWinSeen,
  myChallenge,
  myChallenges,
  myWon,
  requireChallengesTab,
} from '../../controllers/partners/challenges.controller.js';
import {
  getAccount,
  getHome,
  getLevels,
  getMoney,
  getNotification,
  listMessages,
  readMessage,
  markLevelSeen,
  requirePartnerOrSuspended,
  unreadCount,
  updateAccount,
  withdraw,
} from '../../controllers/partners/dashboard.controller.js';
import {
  addContent,
  confirmContent,
  extendDelivery,
  myDeliveries,
  myDelivery,
  myFile,
  partnerUpload,
  quitDelivery,
  reportDeliveryProblem,
  requireDeliveriesTab,
  resubmitContent,
  cancelFile,
  fileState,
  putFilePiece,
  startFile,
} from '../../controllers/partners/deliveries.controller.js';
import {
  addPayoutMethod,
  exportStatement,
  getStatement,
  removePayoutMethod,
} from '../../controllers/partners/money.controller.js';
import { cancelMyWithdrawal, getMyReceipt } from '../../controllers/partners/withdrawals.controller.js';
import {
  answerBatchInvite,
  answerCampaignInvite,
  applyBatch,
  applyCampaign,
  confirmGift,
  declineGift,
  getPrAddress,
  markReceived,
  myBatch,
  myCampaign,
  myCampaigns,
  myGift,
  myOpenBatch,
  myProduct,
  myProducts,
  remind,
  requireActivePartner,
  savePrAddress,
  withdrawBatch,
  withdrawCampaign,
} from '../../controllers/partners/work.controller.js';
import { rateLimit } from '../../middlewares/rateLimit.middleware.js';
import validate from '../../middlewares/validate.middleware.js';
import { PARTNER_TOURS } from '../../constants/partnerTours.js';
import { VIDEO_TYPES } from '../../services/mediaLibrary.js';
import { requireAccounts } from '../../services/partners/accounts.js';
import { MAX_STAT_SHOTS } from '../../services/partners/content/content.js';
import { HOUR } from '../../services/partners/shared.js';
import {
  mongoId,
  idParam,
  payoutValidator,
  statementRules,
  optionalText,
  mobile,
  applicationValidator,
  accountValidator,
  taskParams,
} from '../../validators/partners.validator.js';

const router = Router();

// Mobile networks share one address between many people, so the per-address limits stay loose.
const applyLimit = rateLimit({ max: 20, windowMs: HOUR });

// Any signed-in account
router.post('/apply', applyLimit, applicationValidator, applyToProgram);
router.patch('/apply', applyLimit, applicationValidator, updateApplication);
router.get('/hub', getHubState);

// Partner
router.get('/me/shell', getShell);
router.post('/me/welcome', finishWelcome);
router.post(
  '/me/tours',
  body('reset').optional().isBoolean({ strict: true }),
  body('tours').default([]).isArray({ max: PARTNER_TOURS.length }),
  body('tours.*').isIn(PARTNER_TOURS),
  validate,
  saveTours
);
router.get('/me/messages', requirePartnerOrSuspended, listMessages);
router.post('/me/messages/:id/read', requirePartnerOrSuspended, mongoId('id'), validate, readMessage);
router.get('/me/notifications', listNotifications);
router.post('/me/notifications/read', readNotifications);
router.get('/me/notifications/unread', unreadCount);
router.get('/me/notifications/:id', mongoId('id'), validate, getNotification);
router.get('/me/home', requirePartnerOrSuspended, getHome);
router.post('/me/level-seen', requirePartnerOrSuspended, markLevelSeen);
router.get('/me/levels', requirePartnerOrSuspended, getLevels);
router.get('/me/money', requirePartnerOrSuspended, query('filter').optional().isIn(['all', 'onway', 'holding', 'available', 'withdrawals']), validate, getMoney);
router.get('/me/statement', requirePartnerOrSuspended, statementRules, validate, getStatement);
router.get('/me/statement/export', requirePartnerOrSuspended, statementRules, validate, exportStatement);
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
// Phase 4: campaigns, PR batch, my products, PR address
const work = requirePartnerOrSuspended;
const doWork = [requirePartnerOrSuspended, requireActivePartner];
router.get('/me/campaigns', work, myCampaigns);
router.get('/me/campaigns/:id', work, idParam, myCampaign);
router.post('/me/campaigns/:id/apply', doWork, requireAccounts, mongoId('id'), optionalText('pitch', 500), validate, applyCampaign);
router.post('/me/campaigns/:id/invite', doWork, mongoId('id'), body('accept').isBoolean().toBoolean(), validate, answerCampaignInvite);
router.post('/me/campaigns/:id/withdraw', doWork, mongoId('id'), optionalText('reason', 300), validate, withdrawCampaign);
router.get('/me/batches/open', work, myOpenBatch);
router.get('/me/batches/:id', work, idParam, myBatch);
router.post(
  '/me/batches/:id/apply',
  doWork,
  requireAccounts,
  mongoId('id'),
  body('product').isMongoId().withMessage('Choose a product'),
  body('format').isIn(['reel', 'post', 'stories3']).withMessage('Choose what you will post'),
  body('idea').isObject(),
  body('idea.hook').isString().trim().isLength({ min: 2, max: 300 }).withMessage('Write how you start'),
  body('idea.shows').isString().trim().isLength({ min: 2, max: 500 }).withMessage('Write what you will show'),
  body('idea.why').isString().trim().isLength({ min: 2, max: 300 }).withMessage('Write why people care'),
  body('idea.extra').optional({ values: 'null' }).isString().trim().isLength({ max: 300 }),
  validate,
  applyBatch
);
router.post('/me/batches/:id/invite', doWork, mongoId('id'), body('accept').isBoolean().toBoolean(), body('product').optional({ values: 'null' }).isMongoId(), validate, answerBatchInvite);
router.post('/me/batches/:id/withdraw', doWork, mongoId('id'), optionalText('reason', 300), validate, withdrawBatch);
router.post('/me/remind', doWork, body('kind').isIn(['campaigns', 'batch']), body('on').isBoolean().toBoolean(), validate, remind);
router.get('/me/products', work, myProducts);
router.get('/me/products/:orderId', work, mongoId('orderId'), validate, myProduct);
router.post('/me/products/:orderId/received', doWork, mongoId('orderId'), validate, markReceived);
router.get('/me/gifts/:id', work, idParam, myGift);
router.post('/me/gifts/:id/confirm', doWork, idParam, confirmGift);
router.post('/me/gifts/:id/decline', doWork, idParam, declineGift);
// Phase 5: deliveries, content, files
const deliv = [requirePartnerOrSuspended, requireDeliveriesTab];
const doDeliv = [requirePartnerOrSuspended, requireActivePartner, requireDeliveriesTab];
router.get('/me/deliveries', deliv, myDeliveries);
router.get('/me/deliveries/:kind/:item', deliv, taskParams, validate, myDelivery);
router.post('/me/content', doDeliv, requireAccounts, partnerUpload({ statShots: MAX_STAT_SHOTS, postShot: 1, story: 1 }), addContent);
router.post('/me/content/:id/confirm', doDeliv, mongoId('id'), body('answer').isIn(['yes', 'other', 'no']), validate, confirmContent);
router.post('/me/content/:id/resubmit', doDeliv, mongoId('id'), partnerUpload({ statShots: MAX_STAT_SHOTS, postShot: 1 }), validate, resubmitContent);
// The video itself, in pieces (services/mediaLibrary.js)
router.post(
  '/me/content/:id/file',
  doDeliv,
  mongoId('id'),
  body('name').isString().trim().isLength({ min: 1, max: 200 }).withMessage('Invalid file name'),
  body('size').isInt({ min: 1 }).toInt().withMessage('Invalid file size'),
  body('mime').isIn(VIDEO_TYPES).withMessage('Videos are MP4, MOV or WebM'),
  body('lastModified').optional().isInt({ min: 0 }).toInt(),
  validate,
  startFile
);
router.get('/me/uploads/:id', doDeliv, idParam, fileState);
router.put('/me/uploads/:id', doDeliv, mongoId('id'), query('offset').isInt({ min: 0 }), validate, putFilePiece);
router.delete('/me/uploads/:id', doDeliv, idParam, cancelFile);
router.post('/me/deliveries/:kind/:item/extend', doDeliv, taskParams, optionalText('reason', 300), validate, extendDelivery);
router.post('/me/deliveries/:kind/:item/problem', doDeliv, taskParams, partnerUpload(['photo']), reportDeliveryProblem);
router.post('/me/deliveries/:kind/:item/quit', doDeliv, taskParams, body('reason').isString().trim().isLength({ min: 3, max: 300 }).withMessage('Tell us why'), validate, quitDelivery);
router.get('/me/files/:id', work, mongoId('id'), validate, myFile);
router.get('/me/pr-address', work, getPrAddress);
router.put(
  '/me/pr-address',
  doWork,
  body('governorateId').isMongoId().withMessage('Choose the governorate'),
  body('districtId').optional({ values: 'null' }).isMongoId(),
  body('addressLine').isString().trim().isLength({ min: 6, max: 300 }).withMessage('Write the street, building and flat'),
  mobile('phone'),
  body('isOther').optional().isBoolean().toBoolean(),
  validate,
  savePrAddress
);
router.get('/me/account', requirePartnerOrSuspended, getAccount);
router.put('/me/account', requirePartnerOrSuspended, accountValidator, updateAccount);
router.post('/me/payout-methods', payoutValidator, addPayoutMethod);
router.delete('/me/payout-methods/:methodId', mongoId('methodId'), validate, removePayoutMethod);
router.delete('/me/withdrawals/:id', idParam, cancelMyWithdrawal);
router.get('/me/withdrawals/:id/receipt', requirePartnerOrSuspended, idParam, getMyReceipt);

export default router;
