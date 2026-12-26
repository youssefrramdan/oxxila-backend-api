// src/routes/partners/adminWork.js — the team: challenges, campaigns and PR batches.
import { Router } from 'express';
import { body, param, query } from 'express-validator';
import {
  cancelCampaign,
  cloneCampaign,
  closeCampaign,
  completeEntry,
  createCampaign,
  decideEntry,
  deleteCampaign,
  finishCampaign,
  getCampaign,
  inviteToCampaign,
  listCampaigns,
  listEntries,
  listPeople,
  getCampaignPartner,
  openCampaign,
  reopenCampaign,
  returnCampaign,
  sendResults as sendCampaignResults,
  setCampaignBudget,
  updateCampaign,
} from '../../controllers/partners/campaignsAdmin.controller.js';
import {
  hubCreate,
  hubList,
  hubPause,
  hubDetail,
  hubPartner,
  hubRemove,
  hubRoundDetail,
  hubRoundExport,
  hubRounds,
  hubUpdate,
  setChallengeBudget,
} from '../../controllers/partners/challenges.controller.js';
import {
  cancelGift,
  closeBatch,
  createBatch,
  createGift,
  deleteBatch,
  finishBatch,
  getBatch,
  getStock,
  inviteToBatch,
  listBatches,
  listRequests,
  openBatch,
  reopenBatch,
  searchStockProducts,
  sendResults as sendBatchResults,
  updateBatch,
  updateRequest,
} from '../../controllers/partners/pr.controller.js';
import { getContest, pickWinner, rateContent, saveContestSettings } from '../../controllers/partners/contest.controller.js';
import { getFreeProducts, getWorkReview } from '../../controllers/partners/workReview.controller.js';
import { requirePermission } from '../../middlewares/permission.middleware.js';
import validate from '../../middlewares/validate.middleware.js';
import { CHALLENGE_PERIODS } from '../../models/PartnerChallenge.js';
import {
  mongoId,
  idParam,
  optionalText,
  budgetValidator,
  campaignValidator,
  inviteValidator,
  batchValidator,
  hubChallengeValidator,
} from '../../validators/partners.validator.js';
import { cRead, cUpdate, read, update, create, remove, pay } from './guards.js';
import { isMonth } from '../../services/partners/contest.js';

const router = Router();

// What is promised now: budgets, approvals, held stock, free products
router.get('/work-review', read, getWorkReview);
router.get('/free-products', read, query('page').optional().toInt().isInt({ min: 1 }), query('partner').optional().isMongoId(), validate, getFreeProducts);

// Best video of the month
router.get('/contest', cRead, query('month').optional().custom(isMonth), validate, getContest);
router.put(
  '/contest/settings',
  pay,
  body('enabled').optional().isBoolean({ strict: true }),
  body('prize').optional().toFloat().isFloat({ min: 1, max: 100000 }).withMessage('Write the prize in EGP'),
  body('teamWeight').optional().toInt().isInt({ min: 0, max: 100 }).withMessage('A share is 0 to 100'),
  body(['startDay', 'endDay']).optional({ values: 'null' }).isDate({ format: 'YYYY-MM-DD', strictMode: true }).withMessage('Write the day as YYYY-MM-DD'),
  validate,
  saveContestSettings
);
router.post('/contest/:month/winner', pay, param('month').custom(isMonth), body('content').isMongoId(), validate, pickWinner);
router.put('/content/:id/rating', cUpdate, mongoId('id'), body('stars').optional({ values: 'null' }).toInt().isInt({ min: 1, max: 5 }), validate, rateContent);

// Challenges hub (phase 3)
router.get('/challenge-hub', read, hubList);
router.post('/challenge-hub', requirePermission('partners', 'create'), hubChallengeValidator(false), hubCreate);
router.get('/challenge-hub/rounds', read, query('challenge').optional().isMongoId(), query('period').optional().isIn(CHALLENGE_PERIODS), query('empty').optional().isBoolean(), validate, hubRounds);
router.get('/challenge-hub/rounds/:id', read, idParam, hubRoundDetail);
router.get('/challenge-hub/rounds/:id/export', read, idParam, hubRoundExport);
router.get('/challenge-hub/:id', read, idParam, hubDetail);
router.get('/challenge-hub/:id/partners/:partner', read, mongoId('id'), mongoId('partner'), validate, hubPartner);
router.put('/challenge-hub/:id', update, idParam, hubChallengeValidator(true), hubUpdate);
router.post('/challenge-hub/:id/pause', update, mongoId('id'), body('paused').isBoolean().toBoolean(), optionalText('note', 300), validate, hubPause);
router.put('/challenge-hub/:id/budget', pay, budgetValidator, setChallengeBudget);
router.delete('/challenge-hub/:id', requirePermission('partners', 'delete'), idParam, hubRemove);

// Campaigns (phase 4)
router.get('/campaigns', read, query('status').optional().isIn(['active', 'done', 'all']), query('kind').optional().isIn(['content', 'sales', 'boost']), validate, listCampaigns);
router.post('/campaigns', create, campaignValidator(false), createCampaign);
router.get('/campaigns/:id', read, idParam, getCampaign);
router.put('/campaigns/:id', update, idParam, campaignValidator(true), updateCampaign);
router.delete('/campaigns/:id', remove, idParam, deleteCampaign);
for (const [name, handler] of [['open', openCampaign], ['close', closeCampaign], ['reopen', reopenCampaign], ['cancel', cancelCampaign], ['finish', finishCampaign], ['clone', cloneCampaign]]) {
  router.post(`/campaigns/:id/${name}`, name === 'clone' ? create : update, idParam, handler);
}
router.post('/campaigns/:id/return', update, mongoId('id'), optionalText('note', 300), validate, returnCampaign);
router.put('/campaigns/:id/budget', pay, budgetValidator, setCampaignBudget);
router.get('/campaigns/:id/entries', read, mongoId('id'), query('sort').optional().isIn(['sales', 'tier', 'date', 'active']), query('page').optional().toInt().isInt({ min: 1 }), query('limit').optional().toInt().isInt({ min: 1, max: 200 }), validate, listEntries);
router.get('/campaigns/:id/people', read, idParam, listPeople);
router.get('/campaigns/:id/partners/:partner', read, mongoId('id'), mongoId('partner'), validate, getCampaignPartner);
router.put(
  '/campaigns/:id/entries/:entryId',
  update,
  mongoId('id'),
  mongoId('entryId'),
  body('decision').custom((v) => v === null || ['accepted', 'declined'].includes(v)).withMessage('Choose accepted, declined or null'),
  optionalText('reason', 300),
  validate,
  decideEntry
);
router.post('/campaigns/:id/send-results', update, mongoId('id'), body('dryRun').optional().isBoolean().toBoolean(), validate, sendCampaignResults);
router.post('/campaigns/:id/invite', update, mongoId('id'), inviteValidator, inviteToCampaign);
router.post('/campaigns/:id/entries/:entryId/complete', update, mongoId('id'), mongoId('entryId'), validate, completeEntry);

// PR batches, stock, gifts (phase 4)
router.get('/pr/batches', read, listBatches);
router.post('/pr/batches', create, batchValidator(false), createBatch);
router.get('/pr/batches/:id', read, idParam, getBatch);
router.put('/pr/batches/:id', update, idParam, batchValidator(true), updateBatch);
router.delete('/pr/batches/:id', remove, idParam, deleteBatch);
for (const [name, handler] of [['open', openBatch], ['close', closeBatch], ['reopen', reopenBatch], ['finish', finishBatch]]) {
  router.post(`/pr/batches/:id/${name}`, update, idParam, handler);
}
router.get('/pr/batches/:id/requests', read, mongoId('id'), query('page').optional().toInt().isInt({ min: 1 }), query('limit').optional().toInt().isInt({ min: 1, max: 200 }), validate, listRequests);
router.post('/pr/batches/:id/send-results', update, mongoId('id'), body('dryRun').optional().isBoolean().toBoolean(), validate, sendBatchResults);
router.post('/pr/batches/:id/invite', update, mongoId('id'), inviteValidator, inviteToBatch);
router.put(
  '/pr/requests/:id',
  update,
  mongoId('id'),
  body('rating').optional().custom((v) => v === null || ['strong', 'good', 'weak'].includes(v)),
  body('note').optional({ values: 'null' }).isString().trim().isLength({ max: 300 }),
  body('decision').optional().custom((v) => v === null || ['accepted', 'next', 'declined'].includes(v)),
  body('reason').optional({ values: 'null' }).isString().trim().isLength({ max: 300 }),
  body('product').optional().isMongoId(),
  validate,
  updateRequest
);
router.get('/pr/stock', read, getStock);
router.get('/pr/stock/products', read, searchStockProducts);
router.post(
  '/pr/gifts',
  create,
  body('partner').optional().isMongoId(),
  body('partners').optional().isArray({ min: 1, max: 50 }),
  body('partners.*').isMongoId(),
  body('partner').custom((v, { req }) => Boolean(v) || (Array.isArray(req.body.partners) && req.body.partners.length > 0)).withMessage('Choose at least one partner'),
  body('items').isArray({ min: 1, max: 10 }),
  body('items.*.product').isMongoId(),
  body('items.*.qty').toInt().isInt({ min: 1, max: 20 }),
  optionalText('message', 300),
  validate,
  createGift
);
router.post('/pr/gifts/:id/cancel', update, idParam, cancelGift);

export default router;
