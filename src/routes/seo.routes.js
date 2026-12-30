// src/routes/seo.routes.js: what Nginx asks for when a crawler or a shopper opens a store address
// (see deploy/nginx-oxxilapharma.includes). Any failure answers 503 and Nginx serves the plain app.
import { Router } from 'express';
import logger from '../config/logger.js';
import { loadProductDetail } from '../services/productDetail.js';
import { loadFirstProducts } from '../services/productList.js';
import { buildMetaFeed, buildRobots, buildSitemap, resolvePage } from '../services/seo/index.js';
import { loadPublicBanners } from '../controllers/banner.controller.js';
import { loadPublicTopBar } from '../controllers/topBar.controller.js';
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

// The bar and the shop's banners change rarely, so half a minute of them is kept.
const KEEP_MS = 30_000;
const kept = (load) => {
  let cache = { at: 0, data: null };
  return async () => {
    if (Date.now() - cache.at > KEEP_MS) cache = { at: Date.now(), data: await load() };
    return cache.data;
  };
};
const pageTopBar = kept(loadPublicTopBar);
const pageBanners = kept(loadPublicBanners);
const isShop = (pathname) => /^\/(en\/)?shop\/?$/.test(pathname);
// The whole listing, also when an ad added its own parameters; with a filter or a page number the app asks itself.
const AD_PARAMS = /^(utm_\w+|\w*clid|ref|_g\w+)$/;
const isWholeListing = (pathname, query) =>
  /^\/(en\/)?categories\/?$/.test(pathname) && Object.keys(query).every((name) => AD_PARAMS.test(name));

router.get(/^\/page(\/.*)?$/, guarded(async (req, res) => {
  const pathname = req.path.slice('/page'.length) || '/';
  const at = req.originalUrl.indexOf('?');
  const result = await resolvePage(pathname, at === -1 ? '' : req.originalUrl.slice(at));
  res.set('Cache-Control', 'no-cache');
  if (result.location) return res.redirect(301, result.location);
  // Without it the page still works: the app then asks the API itself.
  const skip = (err) => {
    logger.warn(`Page data of ${pathname} failed: ${err.message}`);
    return null;
  };
  const [product, topBar, banners, products] = await Promise.all([
    result.productId ? loadProductDetail({ _id: result.productId, isActive: true }).catch(skip) : null,
    pageTopBar().catch(skip),
    isShop(pathname) ? pageBanners().catch(skip) : null,
    isWholeListing(pathname, req.query) ? loadFirstProducts().catch(skip) : null,
  ]);
  const html = renderHtml(await readTemplate(), result.page, { ...result.options, product, topBar, banners, products });
  return res.status(result.status).type('html').send(html);
}));

export default router;
