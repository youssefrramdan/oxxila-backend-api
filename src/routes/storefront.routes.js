// src/routes/storefront.routes.js: tracking ids and product videos for the storefront, and the browsing
// events it passes on to Meta (services/metaCapi.js). Purchases are not accepted here: checkout sends them.
import { Router } from 'express';
import { body, param } from 'express-validator';
import Product from '../models/Product.js';
import SiteSettings from '../models/SiteSettings.js';
import { rateLimit } from '../middlewares/rateLimit.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import { streamMedia } from '../services/partners/content/storage.js';
import { publicVideo } from '../services/productVideos.js';
import ApiError from '../utils/apiError.js';
import { adClientOf, capiReady, sendStoreEvent } from '../services/metaCapi.js';
import asyncHandler from 'express-async-handler';
import sendResponse from '../utils/apiResponse.js';

const router = Router();

/**
 * @desc    Tracking ids. The test code and the token state stay in the dashboard.
 * @route   GET /api/v1/storefront/tracking
 * @access  Public
 */
router.get(
  '/tracking',
  asyncHandler(async (_req, res) => {
    const [{ tracking }, own] = await Promise.all([
      SiteSettings.getSingleton(),
      Product.find({ catalogId: { $nin: ['', null] } }).select('catalogId').lean(),
    ]);
    const pixelOn = tracking?.metaPixelEnabled !== false;
    sendResponse(res, {
      message: 'Tracking settings retrieved successfully',
      data: {
        metaPixelId: pixelOn ? (tracking?.metaPixelId ?? '') : '',
        ga4Id: tracking?.ga4Id ?? '',
        gtmId: tracking?.gtmId ?? '',
        serverEvents: pixelOn && capiReady(),
        /** Products whose id in the Meta catalogue is not their id here. */
        catalogIds: Object.fromEntries(own.map((row) => [String(row._id), row.catalogId])),
      },
    });
  }),
);

/**
 * @desc    Pass a browsing event on to Meta with the id the browser pixel used
 * @route   POST /api/v1/storefront/events
 * @access  Public
 */
router.post(
  '/events',
  rateLimit({ max: 240, windowMs: 10 * 60 * 1000 }),
  body('name').isIn(['ViewContent', 'AddToCart', 'InitiateCheckout']).withMessage('Unknown event'),
  body('eventId').isString().matches(/^[\w.-]{8,80}$/).withMessage('Invalid event id'),
  body('url').isURL({ require_tld: false, protocols: ['http', 'https'], require_protocol: true }).isLength({ max: 1000 }),
  body('value').isFloat({ min: 0, max: 1_000_000 }).toFloat(),
  body('lines').isArray({ min: 1, max: 50 }),
  body('lines.*.product').isMongoId(),
  body('lines.*.quantity').isInt({ min: 1, max: 1000 }).toInt(),
  body('lines.*.price').optional().isFloat({ min: 0, max: 1_000_000 }).toFloat(),
  validate,
  (req, res) => {
    const { name, eventId, url, lines, value } = req.body;
    // The shopper does not wait for Meta.
    void sendStoreEvent({ name, eventId, url, lines, value, client: adClientOf(req) });
    res.status(202).end();
  },
);

/**
 * @desc    A video of a product on sale, or its still picture
 * @route   GET /api/v1/storefront/videos/:id   and   /videos/:id/poster
 * @access  Public
 */
const serveVideo = (what) =>
  asyncHandler(async (req, res) => {
    const file = await publicVideo(req.params.id);
    if (!file || (what === 'poster' && !file.poster)) throw new ApiError('Video not found', 404);
    const media = what === 'poster' ? { path: file.poster, mime: 'image/jpeg' } : file;
    // An hour only: a hidden or deleted video should not keep playing from caches for long.
    await streamMedia(req, res, media, { cacheControl: 'public, max-age=3600' });
  });
router.get('/videos/:id', param('id').isMongoId(), validate, serveVideo('video'));
router.get('/videos/:id/poster', param('id').isMongoId(), validate, serveVideo('poster'));

export default router;
