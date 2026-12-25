// src/routes/seo.routes.js: what Nginx asks for when a crawler or a shopper opens a store address
// (see deploy/nginx-oxxilapharma.includes). Any failure answers 503 and Nginx serves the plain app.
import { Router } from 'express';
import logger from '../config/logger.js';
import { loadProductDetail } from '../services/productDetail.js';
import { buildMetaFeed, buildRobots, buildSitemap, resolvePage } from '../services/seo/index.js';
import { readTemplate, renderHtml } from '../services/seo/html.js';

const router = Router();

const guarded = (handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (err) {
    logger.error(`SEO ${req.originalUrl} failed: ${err.message}`);
    res.status(503).set('Cache-Control', 'no-store').type('text/plain').send('Temporarily unavailable');
  }
};

router.get('/robots.txt', guarded(async (_req, res) => {
  res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(buildRobots());
}));
router.get('/sitemap.xml', guarded(async (_req, res) => {
  res.type('application/xml').set('Cache-Control', 'public, max-age=600').send(await buildSitemap());
}));
router.get('/feeds/meta.xml', guarded(async (_req, res) => {
  res.type('application/xml').set('Cache-Control', 'public, max-age=600').send(await buildMetaFeed());
}));

// The same texts as JSON, for pages opened inside the running app.
router.get('/meta', guarded(async (req, res) => {
  const path = String(req.query.path ?? '');
  if (!path.startsWith('/') || path.length > 500) return res.status(400).json({ success: false, message: 'path is required' });
  const { page, location } = await resolvePage(path);
  const { body, faq, links, rating, reviews, ...data } = page ?? {}; // only the served HTML needs these
  return res.set('Cache-Control', 'no-cache').json({ success: true, message: 'OK', data: location ? { moved: location } : data });
}));

router.get(/^\/page(\/.*)?$/, guarded(async (req, res) => {
  const pathname = req.path.slice('/page'.length) || '/';
  const at = req.originalUrl.indexOf('?');
  const result = await resolvePage(pathname, at === -1 ? '' : req.originalUrl.slice(at));
  res.set('Cache-Control', 'no-cache');
  if (result.location) return res.redirect(301, result.location);
  // Without it the page still works: the app then asks the API itself.
  const product = result.productId
    ? await loadProductDetail({ _id: result.productId, isActive: true }).catch((err) => {
        logger.warn(`Page data of ${pathname} failed: ${err.message}`);
        return null;
      })
    : null;
  const html = renderHtml(await readTemplate(), result.page, { ...result.options, product });
  return res.status(result.status).type('html').send(html);
}));

export default router;
