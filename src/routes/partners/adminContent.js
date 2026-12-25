// src/routes/partners/adminContent.js — the team: content and deliveries.
import { Router } from 'express';
import { body, query } from 'express-validator';
import {
  adminUpload,
  answerTaskProblem,
  askForOriginal,
  approve as approveContentItem,
  badges as contentBadgesList,
  searchPartners as contentPartnerSearch,
  changes as changesContentItem,
  createContent,
  deliveries as deliveriesList,
  deliveryTasks,
  extendTask,
  getContent,
  getContentSettings,
  gone as goneContentItem,
  library as libraryList,
  libraryFolder,
  libraryZip,
  aiRead,
  aiTake,
  claimUpload,
  fetchUpload,
  ignoreLoose,
  keepPost,
  looseList,
  metaRead,
  releaseUpload,
  markContentFile,
  metaSync,
  metaTest,
  missedTask,
  noFileNeeded,
  problems as problemsList,
  reject as rejectContentItem,
  remindTask,
  removeContent,
  reopen as reopenContentItem,
  reviewList,
  saveContentSettings,
  serveFile,
  setOwner,
  unlinkAccount,
  updateContent,
  uploadFile,
  uploads as uploadsList,
} from '../../controllers/partners/contentAdmin.controller.js';
import { MAX_STAT_SHOTS } from '../../services/partners/content/content.js';
import validate from '../../middlewares/validate.middleware.js';
import { mongoId, idParam, optionalText, taskParams } from '../../validators/partners.validator.js';
import { cRead, cUpdate, cDelete, eitherUpdate } from './guards.js';

const router = Router();

// Content and deliveries (phase 5, permission partnerContent)
router.get('/content/review', cRead, query('status').optional().isIn(['changes', 'approved', 'rejected', 'gone', 'missing', 'all']), query('partner').optional().isMongoId(), query('page').optional().toInt().isInt({ min: 1 }), query('limit').optional().toInt().isInt({ min: 1, max: 100 }), validate, reviewList);
router.get('/content/loose', cRead, looseList);
router.post('/content/loose/ignore', cUpdate, body('ids').isArray({ min: 1, max: 200 }), body('ids.*').isMongoId(), validate, ignoreLoose);
router.get('/content/badges', cRead, contentBadgesList);
router.get('/content/partners', cRead, contentPartnerSearch);
router.get('/content/settings', cRead, getContentSettings);
router.put('/content/settings', eitherUpdate, saveContentSettings);
router.post('/content/meta/test', cUpdate, body('what').optional().isIn(['instagram', 'facebook', 'ai']), validate, metaTest);
router.post('/content/meta/sync', cUpdate, metaSync);
router.get('/content/deliveries/tasks', cRead, deliveryTasks);
router.get('/content/deliveries', cRead, query('kind').isIn(['campaign', 'batch']), query('ref').isMongoId(), validate, deliveriesList);
router.post('/content/tasks/:kind/:item/extend', cUpdate, taskParams, body('days').toInt().isInt({ min: 1, max: 30 }), optionalText('note', 300), validate, extendTask);
router.post('/content/tasks/:kind/:item/remind', cUpdate, taskParams, validate, remindTask);
router.post('/content/tasks/:kind/:item/missed', cUpdate, taskParams, validate, missedTask);
router.post('/content/tasks/:kind/:item/problem', cUpdate, taskParams, body('action').isIn(['resend', 'cancel']), optionalText('note', 500), validate, answerTaskProblem);
router.get('/content/problems', cRead, query('state').optional().isIn(['open', 'all']), validate, problemsList);
router.get('/content/uploads', cRead, uploadsList);
router.get('/content/library', cRead, query('by').optional().isIn(['task', 'partner', 'day']), validate, libraryList);
router.get('/content/library/folder', cRead, query('by').optional().isIn(['task', 'partner', 'day']), query('key').isString().notEmpty(), validate, libraryFolder);
router.get('/content/library/folder/zip', cRead, query('by').optional().isIn(['task', 'partner', 'day']), query('key').isString().notEmpty(), validate, libraryZip);
router.post('/content/library/upload', cUpdate, adminUpload(['file']), body('content').isMongoId(), validate, uploadFile);
router.get('/content/files/:id', cRead, mongoId('id'), validate, serveFile);
router.post('/content', cUpdate, adminUpload({ statShots: MAX_STAT_SHOTS, file: 1 }), body('partner').isMongoId(), optionalText('url', 500), body('format').optional().isIn(['reel', 'post', 'story']), validate, createContent);
router.get('/content/:id', cRead, idParam, getContent);
router.put('/content/:id', cUpdate, mongoId('id'), body('stats').optional().isObject(), body('format').optional().isIn(['reel', 'post']), body('products').optional({ values: 'null' }).isArray({ max: 10 }), body('products.*').isMongoId(), validate, updateContent);
router.post('/content/:id/approve', cUpdate, mongoId('id'), body('saveFile').optional().isBoolean().toBoolean(), validate, approveContentItem);
router.post('/content/:id/changes', cUpdate, mongoId('id'), body('note').isString().trim().isLength({ min: 2, max: 500 }).withMessage('Write what to change'), validate, changesContentItem);
router.post('/content/:id/reject', cUpdate, mongoId('id'), optionalText('note', 500), validate, rejectContentItem);
router.post('/content/:id/reopen', cUpdate, idParam, reopenContentItem);
router.post('/content/:id/gone', cUpdate, idParam, goneContentItem);
router.post('/content/:id/owner', cUpdate, mongoId('id'), body('partner').isMongoId(), body('remember').optional().isBoolean().toBoolean(), validate, setOwner);
router.post('/content/:id/owner/forget', cUpdate, idParam, unlinkAccount);
router.post('/content/:id/still-there', cUpdate, idParam, keepPost);
router.post('/content/:id/meta-read', cUpdate, idParam, metaRead);
router.post('/content/:id/ai-read', cUpdate, idParam, aiRead);
router.post('/content/:id/ai-take', cUpdate, mongoId('id'), body('stats').isObject(), validate, aiTake);
router.post('/content/:id/file/claim', cUpdate, idParam, claimUpload);
router.post('/content/:id/file/release', cUpdate, idParam, releaseUpload);
router.post('/content/:id/file/fetch', cUpdate, idParam, fetchUpload);
router.post('/content/:id/file/ask-original', cUpdate, idParam, askForOriginal);
router.post('/content/:id/file/mark', cUpdate, mongoId('id'), body('mark').optional({ values: 'null' }).isIn(['clean', 'watermark']), validate, markContentFile);
router.post('/content/:id/file/not-needed', cUpdate, idParam, noFileNeeded);
router.post('/content/:id/file', cUpdate, mongoId('id'), adminUpload(['file']), uploadFile);
router.delete('/content/:id', cDelete, idParam, removeContent);

export default router;
