// src/routes/media.routes.js: the media library. The store's videos belong to the products permission and
// partner work to partnerContent; routes that serve both check the file's own source in the controller.
import express, { Router } from 'express';
import { body, param, query } from 'express-validator';
import * as media from '../controllers/media.controller.js';
import { allowTo, protectedRoutes } from '../middlewares/auth.middleware.js';
import { requirePermission } from '../middlewares/permission.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import { MAX_POSTER_BYTES, PICTURE_TYPES, VIDEO_TYPES } from '../services/mediaLibrary.js';

const router = Router();
const id = param('id').isMongoId().withMessage('Invalid id');
const folderName = body('name').isString().trim().isLength({ min: 1, max: 80 }).withMessage('A folder name is 1 to 80 characters');
const can = (action) => requirePermission('products', action);
/** Products or partner content; the controller then checks what is asked for. */
const either = (action) => (req, res, next) => can(action)(req, res, (error) => (error ? requirePermission('partnerContent', action)(req, res, next) : next()));

router.get('/watch/:id', id, validate, media.watch('video'));
router.get('/watch/:id/poster', id, validate, media.watch('poster'));
router.get('/pictures/:id', id, validate, media.openPicture);

router.use(protectedRoutes, allowTo('admin'));

router.get('/folders', can('read'), media.listFolders);
router.post('/folders', can('update'), folderName, body('product').optional({ values: 'null' }).isMongoId(), validate, media.createFolder);
router.put('/folders/:id', can('update'), id, folderName, validate, media.renameFolder);
router.delete('/folders/:id', can('delete'), id, validate, media.deleteFolder);

router.get(
  '/files',
  either('read'),
  query('source').optional().isIn(['store', 'partners']),
  ...['folder', 'product'].map((key) => query(key).optional().isMongoId()),
  query('type').optional().isIn(['picture', 'video']),
  query('used').optional().isIn(['yes', 'no']),
  query('keyword').optional().isString().isLength({ max: 100 }),
  query('page').optional().isInt({ min: 1 }),
  validate,
  media.listFiles
);
router.put('/files/:id', can('update'), id, body('name').optional().isString().trim().isLength({ min: 1, max: 200 }), body('folder').optional().isMongoId(), validate, media.updateFile);
router.put('/files/:id/poster', either('update'), id, validate, express.raw({ type: 'image/jpeg', limit: MAX_POSTER_BYTES }), media.setPoster);
router.put(
  '/files/:id/share',
  can('read'),
  requirePermission('knowledge', 'update'),
  id,
  body('product').optional({ values: 'falsy' }).isMongoId(),
  body('titleAr').isString().trim().isLength({ min: 2, max: 120 }).withMessage('Give the video a title'),
  body('titleEn').optional().isString().trim().isLength({ max: 120 }),
  validate,
  media.shareFile
);
router.delete('/files/:id/share', can('read'), requirePermission('knowledge', 'update'), id, validate, media.unshareFile);
router.delete('/files/:id', can('delete'), id, validate, media.deleteFile);

router.get('/uploads', either('update'), media.listUploads);
router.post(
  '/uploads',
  either('update'),
  body('content').optional().isMongoId(),
  body('folder').if(body('content').not().exists()).isMongoId().withMessage('Choose a folder'),
  body('name').isString().trim().isLength({ min: 1, max: 200 }).withMessage('Invalid file name'),
  body('size').isInt({ min: 1 }).toInt().withMessage('Invalid file size'),
  body('mime').isIn([...VIDEO_TYPES, ...PICTURE_TYPES]).withMessage('Videos are MP4, MOV or WebM, and pictures are JPG, PNG or WebP'),
  body('lastModified').optional().isInt({ min: 0 }).toInt(),
  ...['width', 'height', 'duration'].map((key) => body(key).optional({ values: 'null' }).isFloat({ min: 0 }).toFloat()),
  validate,
  media.startUpload
);
router.get('/uploads/:id', either('update'), id, validate, media.getUpload);
router.put('/uploads/:id', either('update'), id, query('offset').isInt({ min: 0 }), validate, media.putPiece);
router.delete('/uploads/:id', either('update'), id, validate, media.cancelUpload);

export default router;
