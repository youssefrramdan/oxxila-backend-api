// src/services/seo/html.js: puts a page's texts into the published index.html, so crawlers and link
// previews that never run JavaScript still get a real page. React replaces #root when it starts.
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const WEB_ROOT = () => process.env.WEB_ROOT || '/var/www/dash_oxxilap_usr/data/www/oxxilapharma.com';

let cached = { file: '', mtimeMs: 0, html: '' };

/** The published index.html; re-read only when a deploy replaced it. */
export const readTemplate = async () => {
  const file = path.join(WEB_ROOT(), 'index.html');
  const { mtimeMs } = await stat(file);
  if (cached.file !== file || cached.mtimeMs !== mtimeMs) {
    cached = { file, mtimeMs, html: await readFile(file, 'utf8') };
  }
  return cached.html;
};

export const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** JSON inside <script>: "</script>" in a product text must not end the tag. */
export const jsonForScript = (value) =>
  JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const meta = (attr, name, content) =>
  content ? `<meta ${attr}="${name}" content="${escapeHtml(content)}" data-seo />` : '';

export const headTags = (page, { googleVerification } = {}) =>
  [
    page.noindex ? '<meta name="robots" content="noindex" data-seo />' : '',
    page.canonical ? `<link rel="canonical" href="${escapeHtml(page.canonical)}" data-seo />` : '',
    ...(page.alternates ?? []).map(
      (alt) => `<link rel="alternate" hreflang="${alt.hreflang}" href="${escapeHtml(alt.href)}" data-seo />`
    ),
    meta('property', 'og:site_name', 'Oxxila Pharma'),
    meta('property', 'og:type', page.ogType),
    meta('property', 'og:title', page.title),
    meta('property', 'og:description', page.description),
    meta('property', 'og:url', page.canonical),
    meta('property', 'og:image', page.image),
    meta('property', 'og:locale', page.lang === 'en' ? 'en_US' : 'ar_EG'),
    meta('property', 'product:price:amount', page.price),
    meta('property', 'product:price:currency', page.price ? 'EGP' : ''),
    meta('name', 'twitter:card', page.image ? 'summary_large_image' : 'summary'),
    meta('name', 'google-site-verification', googleVerification),
    page.jsonLd ? `<script type="application/ld+json" data-seo>${jsonForScript(page.jsonLd)}</script>` : '',
  ]
    .filter(Boolean)
    .join('\n    ');

const bodyHtml = (page) => {
  const en = page.lang === 'en';
  const parts = [`<h1>${escapeHtml(page.h1 || page.title)}</h1>`];
  if (page.body || page.description) parts.push(`<p>${escapeHtml(page.body || page.description)}</p>`);
  if (page.price) {
    const stock = page.inStock ? (en ? 'In stock' : 'متوفر') : en ? 'Out of stock' : 'غير متوفر';
    parts.push(`<p>${page.price} ${en ? 'EGP' : 'جنيه'} · ${stock}</p>`);
  }
  if (page.rating) {
    const { ratingsAverage, ratingsQuantity } = page.rating;
    parts.push(`<p>${en ? 'Rating' : 'التقييم'}: ${ratingsAverage} / 5 (${ratingsQuantity})</p>`);
  }
  for (const review of page.reviews ?? []) {
    const title = review.title ? `${review.title}: ` : '';
    parts.push(`<blockquote>${escapeHtml(`${review.name} (${review.rating} / 5): ${title}${review.comment}`)}</blockquote>`);
  }
  for (const faq of page.faq ?? []) {
    parts.push(`<h2>${escapeHtml(faq.question)}</h2><p>${escapeHtml(faq.answer)}</p>`);
  }
  if (page.links?.length) {
    parts.push(
      `<ul>${page.links.map((l) => `<li><a href="${escapeHtml(l.url)}">${escapeHtml(l.name)}</a></li>`).join('')}</ul>`
    );
  }
  return `<div data-seo-body style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">${parts.join('')}</div>`;
};

// The page's main photo is asked for with the page, not after the app has started. Same widths and
// sizes as the gallery (GALLERY_WIDTHS / GALLERY_SIZES in the storefront's utils/productImage.ts).
const GALLERY = { widths: [480, 720, 960, 1200], sizes: '(min-width: 1024px) 45vw, 90vw' };
// BANNER_WIDTHS / BANNER_SIZES in the same file.
const BANNER = { widths: [480, 720, 960, 1400], sizes: '(min-width: 1536px) 900px, min(828px, 96vw)' };
// CARD_WIDTHS / CARD_SIZES in the same file; two cards share the first row on most phones.
const CARD = { widths: [240, 360, 480, 800], sizes: '(min-width: 768px) 300px, (min-width: 400px) 44vw, 90vw' };
export const photoPreload = (image, { widths, sizes } = GALLERY) => {
  const src = typeof image === 'string' ? image.trim() : '';
  const match = /^(https:\/\/res\.cloudinary\.com\/.*?\/image\/upload\/)(.+)$/.exec(src);
  if (!match || /\.(svg|gif)(\?|$)/i.test(src) || /^[a-z]{1,3}_[^/]+\//i.test(match[2])) return '';
  const at = (width) => `${match[1]}f_auto,q_auto,w_${width}/${match[2]}`;
  const set = widths.map((width) => `${at(width)} ${width}w`).join(', ');
  return `<link rel="preload" as="image" href="${escapeHtml(at(widths.at(-1)))}" imagesrcset="${escapeHtml(set)}" imagesizes="${sizes}" fetchpriority="high" />\n    `;
};

/** The home page's main photo: the build names the file in a meta tag, and only the home page asks for it. */
const homePhotoPreload = (html, page) => {
  if (!/^https?:\/\/[^/]+(\/en)?\/?$/.test(page.canonical ?? '')) return html;
  return html.replace(/<meta name="home-photo" content="([^"]+)"[^>]*>/, (_tag, href) => `<link rel="preload" as="image" href="${href}" fetchpriority="high" />`);
};

const dataScript = (id, data) => (data ? `<script type="application/json" id="${id}">${jsonForScript(data)}</script>\n    ` : '');

// Replacements are functions: product text may contain "$&", which a string replacement would expand.
// `product`, `topBar`, `banners` and `products`: the page's data for the app itself, so showing it never waits for (or fails with) another request.
export const renderHtml = (template, page, { product, topBar, banners, products, ...options } = {}) =>
  homePhotoPreload(template, page)
    .replace(/<html\b[^>]*>/, (tag) =>
      tag
        .replace(/\blang="[^"]*"/, () => `lang="${page.lang}"`)
        .replace(/\bdir="[^"]*"/, () => `dir="${page.lang === 'en' ? 'ltr' : 'rtl'}"`)
    )
    .replace(/<title>[\s\S]*?<\/title>/, () => `<title>${escapeHtml(page.title)}</title>`)
    .replace(
      /<meta name="description"[^>]*>/,
      () => `<meta name="description" content="${escapeHtml(page.description)}" />`
    )
    // Before the app's scripts, so the photo is the first thing to arrive.
    .replace(/<meta name="viewport"[^>]*>/, (tag) => {
      const cards = (products?.data ?? []).slice(0, 2).map((card) => photoPreload(card.images?.[0], CARD));
      return `${tag}\n    ${photoPreload(product?.images?.[0]) || photoPreload(banners?.[0]?.image, BANNER) || cards.join('')}`;
    })
    .replace('</head>', () => `    ${headTags(page, options)}\n  </head>`)
    .replace(
      '<div id="root">',
      () =>
        `${dataScript('page-product', product)}${dataScript('page-top-bar', topBar)}${dataScript('page-banners', banners)}${dataScript('page-products', products)}<div id="root">\n      ${bodyHtml(page)}`
    );
