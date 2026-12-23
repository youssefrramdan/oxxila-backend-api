// src/services/seo/site.js: the public addresses of the store. One host, Arabic on the plain path,
// English under /en. Every canonical, sitemap entry and feed link is built here.
export const siteUrl = () => (process.env.CLIENT_URL || 'https://www.oxxilapharma.com').trim().replace(/\/+$/, '');

export const LANGS = ['ar', 'en'];

/** '/shop' + 'en' → '/en/shop'; '/' + 'en' → '/en'. */
export const localPath = (path, lang) => {
  const clean = path === '/' ? '' : path.replace(/\/+$/, '');
  return lang === 'en' ? `/en${clean}` : clean || '/';
};

export const pageUrl = (path, lang) => `${siteUrl()}${localPath(path, lang)}`;

export const productPath = (slug) => `/products/${encodeURIComponent(slug)}`;

/** '/en/shop' → { lang: 'en', path: '/shop' }. */
export const splitLang = (pathname) => {
  const match = /^\/en(?=\/|$)/.exec(pathname);
  const rest = (match ? pathname.slice(3) : pathname).replace(/\/+$/, '') || '/';
  return { lang: match ? 'en' : 'ar', path: rest };
};

/** hreflang links for a page that exists in both languages. */
export const alternates = (path) => [
  { hreflang: 'ar-EG', href: pageUrl(path, 'ar') },
  { hreflang: 'en-EG', href: pageUrl(path, 'en') },
  { hreflang: 'x-default', href: pageUrl(path, 'ar') },
];
