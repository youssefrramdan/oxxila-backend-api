// src/services/seo/index.js: loads what a storefront address shows and answers with its page, a
// permanent redirect, or "not found".
import District from '../../models/District.js';
import FAQ from '../../models/FAQ.js';
import Governorate from '../../models/Governorate.js';
import Product from '../../models/Product.js';
import Review from '../../models/Review.js';
import SiteSettings from '../../models/SiteSettings.js';
import { refreshProductOffers } from '../../utils/productOffer.js';
import { buildFixedPage, buildProductPage, mergedPages, plainText, productTexts, shareImage } from './meta.js';
import { findPage } from './pages.js';
import { LANGS, alternates, localPath, pageUrl, productPath, splitLang } from './site.js';
import { escapeHtml } from './html.js';

const OBJECT_ID = /^[a-f\d]{24}$/i;
const PRODUCT_FIELDS =
  'name nameEn nameAr slug images price priceAfterDiscount offerEndsAt stock description descriptionAr category brand seo catalogId isActive updatedAt';

// The product page opens with its three newest reviews; search data may only name reviews on screen.
const REVIEWS_ON_PAGE = 3;

const populated = (query) =>
  query.select(PRODUCT_FIELDS).populate('category', 'name nameEn nameAr slug').populate('brand', 'name nameEn nameAr');

/**
 * Live product for an address: its slug first, then a slug it used to have.
 * `moved` = the visitor used an old address (or a raw id) and belongs on the current one.
 */
export const findProductByAddress = async (raw) => {
  const slug = String(raw).toLowerCase();
  const bySlug = await populated(Product.findOne({ slug, isActive: true })).lean();
  if (bySlug) return { product: bySlug, moved: slug !== raw };
  const filter = OBJECT_ID.test(slug) ? { _id: slug } : { slugHistory: slug };
  const old = await populated(Product.findOne({ ...filter, isActive: true })).sort({ updatedAt: -1 }).lean();
  return old ? { product: old, moved: true } : null;
};

const listProducts = async () => {
  const products = await populated(Product.find({ isActive: true })).sort({ createdAt: -1 }).limit(1000).lean();
  await refreshProductOffers(products);
  return products;
};

/** The dearest delivery to anywhere we ship; undefined when there is none. */
const maxShippingPrice = async () => {
  const governorates = await Governorate.find({ isActive: true }).select('shippingPrice').lean();
  if (!governorates.length) return undefined;
  const district = await District.findOne({ governorate: { $in: governorates.map((g) => g._id) }, isCovered: true }).sort({ shippingPrice: -1 }).select('shippingPrice').lean();
  return Math.max(...governorates.map((g) => g.shippingPrice), district?.shippingPrice ?? 0);
};

const notFound = (lang) => ({
  status: 404,
  page: {
    lang,
    noindex: true,
    title: lang === 'en' ? 'Page not found | Oxxila Pharma' : 'الصفحة غير موجودة | أوكسيلا فارما',
    description: '',
    h1: lang === 'en' ? 'Page not found' : 'الصفحة غير موجودة',
  },
});

const decode = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

/** pathname → { status, page } or { status: 301, location }. `search` is kept on redirects. */
export const resolvePage = async (pathname, search = '') => {
  const { lang, path } = splitLang(pathname);
  const settings = (await SiteSettings.getSingleton()).toObject();
  const options = { googleVerification: settings.tracking?.googleVerification };

  const productMatch = /^\/products\/([^/]+)$/.exec(path);
  if (productMatch) {
    const slug = decode(productMatch[1]);
    const found = slug ? await findProductByAddress(slug) : null;
    if (!found) return { ...notFound(lang), options };
    if (found.moved) {
      return { status: 301, location: `${localPath(productPath(found.product.slug), lang)}${search}` };
    }
    await refreshProductOffers(found.product);
    const product = found.product._id;
    const [faqs, rating, reviews, maxShipping] = await Promise.all([
      FAQ.find({ product, isActive: true }).sort({ createdAt: -1 }).lean(),
      Review.visibleRating(product),
      Review.find({ product, isVisible: true })
        .select('title comment rating createdAt user')
        .sort({ createdAt: -1 })
        .limit(REVIEWS_ON_PAGE)
        .populate('user', 'name')
        .lean(),
      maxShippingPrice(),
    ]);
    const page = buildProductPage({ product: found.product, faqs, rating, reviews, maxShipping, settings, lang });
    return { status: 200, productId: product, page, options };
  }

  const fixed = findPage(path);
  if (!fixed) return { ...notFound(lang), options };
  const products = ['home', 'shop', 'categories'].includes(fixed.key) ? await listProducts() : [];
  return { status: 200, page: buildFixedPage({ key: fixed.key, settings, products, lang }), options };
};

// ── Files for crawlers ──

export const buildSitemap = async () => {
  const settings = (await SiteSettings.getSingleton()).toObject();
  const products = await Product.find({ isActive: true }).select('slug updatedAt images').sort({ createdAt: -1 }).lean();
  const entries = [
    ...mergedPages(settings).map((page) => ({ path: page.path })),
    ...products.map((p) => ({ path: productPath(p.slug), lastmod: p.updatedAt, image: p.images?.[0] })),
  ];
  const urls = entries.flatMap((entry) =>
    LANGS.map((lang) =>
      [
        '  <url>',
        `    <loc>${escapeHtml(pageUrl(entry.path, lang))}</loc>`,
        ...alternates(entry.path).map(
          (alt) => `    <xhtml:link rel="alternate" hreflang="${alt.hreflang}" href="${escapeHtml(alt.href)}"/>`
        ),
        entry.lastmod ? `    <lastmod>${new Date(entry.lastmod).toISOString()}</lastmod>` : '',
        entry.image ? `    <image:image><image:loc>${escapeHtml(entry.image)}</image:loc></image:image>` : '',
        '  </url>',
      ]
        .filter(Boolean)
        .join('\n')
    )
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.join('\n')}
</urlset>
`;
};

export const buildRobots = () => `User-agent: *
Disallow: /admin
Disallow: /en/admin

Sitemap: ${pageUrl('/sitemap.xml', 'ar')}
`;

/** Product feed for the Meta catalogue: the ids are the ones the pixel sends. */
export const buildMetaFeed = async () => {
  const products = await listProducts();
  const money = (value) => `${Number(value).toFixed(2)} EGP`;
  const items = products
    .filter((p) => p.images?.[0])
    .map((p) => {
      const texts = productTexts(p, 'ar');
      const sale = p.priceAfterDiscount != null && p.offerEndsAt ? p.priceAfterDiscount : null;
      const row = {
        'g:id': p.catalogId || p._id,
        'g:title': texts.name,
        'g:description': plainText(texts.body || texts.description),
        'g:link': pageUrl(productPath(p.slug), 'ar'),
        'g:image_link': shareImage(p.images[0]),
        'g:availability': p.stock > 0 ? 'in stock' : 'out of stock',
        'g:condition': 'new',
        'g:price': money(p.price),
        ...(sale != null ? { 'g:sale_price': money(sale) } : {}),
        'g:brand': p.brand?.nameEn || p.brand?.name || 'Oxxila Pharma',
      };
      return `    <item>${Object.entries(row).map(([k, v]) => `<${k}>${escapeHtml(v)}</${k}>`).join('')}</item>`;
    });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>Oxxila Pharma</title>
    <link>${pageUrl('/', 'ar')}</link>
    <description>Oxxila Pharma products</description>
${items.join('\n')}
  </channel>
</rss>
`;
};
