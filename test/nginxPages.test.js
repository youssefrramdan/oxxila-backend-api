// Which rule of deploy/nginx-oxxilapharma.includes answers an address: the public pages come from the API with their own
// canonical, every other address of the app is kept out of search results.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SEO_PAGES } from '../src/services/seo/pages.js';

const config = readFileSync(new URL('../deploy/nginx-oxxilapharma.includes', import.meta.url), 'utf8');
const rules = [...config.matchAll(/^location ~ (\S+) \{([\s\S]*?)^\}/gm)].map(([, pattern, body]) => ({ pattern: new RegExp(pattern), body }));
const ruleFor = (path) => rules.find(({ pattern }) => pattern.test(path))?.body ?? '';

test('public pages are answered by the API and may be indexed', () => {
  const paths = [...SEO_PAGES.map((page) => page.path), '/home', '/products/some-product', '/categories/serum'];
  for (const path of paths.flatMap((p) => [p, p === '/' ? '/en' : `/en${p}`])) {
    assert.match(ruleFor(path), /seo\/page/, path);
    assert.doesNotMatch(ruleFor(path), /noindex/, path);
  }
});

test('every other address of the app is kept out of search results', () => {
  for (const path of ['/cart', '/en/cart', '/checkout/payment', '/login', '/account/orders', '/track-order', '/partners/apply', '/ar/shop', '/mistyped', '/legal/x']) {
    assert.match(ruleFor(path), /X-Robots-Tag "noindex"/, path);
  }
});

test('files, and pages served while the API is down, are not marked', () => {
  assert.equal(ruleFor('/sitemap.xml'), '');
  assert.doesNotMatch(/location @oxxila_app \{[\s\S]*?\}/.exec(config)[0], /noindex/);
});
