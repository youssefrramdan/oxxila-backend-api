import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isValidLink, normalizeHandle, parseLink, resolveFormat } from '../src/services/partners/content/manual.js';

test('instagram: reel, post and story links are normalized', () => {
  const a = parseLink('https://www.instagram.com/reel/CxYz123abc/?igsh=abc&utm=1#x');
  assert.equal(a.ok, true);
  assert.equal(a.url, 'https://instagram.com/reel/CxYz123abc');
  assert.equal(a.platform, 'instagram');
  assert.equal(a.format, 'reel');
  assert.equal(a.externalId, 'CxYz123abc');
  assert.equal(parseLink('instagram.com/reels/CxYz123abc/').url, 'https://instagram.com/reel/CxYz123abc'); // /reels/ = /reel/
  const p = parseLink('HTTPS://INSTAGRAM.COM/p/AbCdE_12-3/');
  assert.equal(p.url, 'https://instagram.com/p/AbCdE_12-3');
  assert.equal(p.format, 'post');
  const withUser = parseLink('https://instagram.com/Sara.Skin/p/CODE12345/');
  assert.equal(withUser.url, 'https://instagram.com/p/CODE12345');
  assert.equal(withUser.handle, 'sara.skin');
  const s = parseLink('https://www.instagram.com/stories/Sara.Skin/3012345678901234567/');
  assert.equal(s.format, 'story');
  assert.equal(s.url, 'https://instagram.com/stories/sara.skin/3012345678901234567');
});

test('instagram: a profile or garbage is refused', () => {
  assert.equal(isValidLink('https://instagram.com/sara.skin'), false);
  assert.equal(isValidLink('https://instagram.com/'), false);
  assert.equal(isValidLink('https://instagram.com/p/'), false);
  assert.equal(isValidLink('not a link'), false);
  assert.equal(isValidLink(''), false);
  assert.equal(isValidLink('ftp://instagram.com/p/ABCDE12345'), false);
  assert.equal(isValidLink('javascript:alert(1)'), false);
  assert.equal(isValidLink('https://localhost/p/x'), false); // no dot in the host
});

test('same post, different spellings, same normalized url (duplicate detection relies on this)', () => {
  const variants = ['https://www.instagram.com/reel/ABCDE12345/', 'http://instagram.com/reel/ABCDE12345?igsh=zzz', 'instagram.com/reels/ABCDE12345', 'https://m.instagram.com/reel/ABCDE12345/#top'];
  assert.equal(new Set(variants.map((v) => parseLink(v).url)).size, 1);
});

test('facebook: posts keep only what identifies them', () => {
  const w = parseLink('https://m.facebook.com/watch/?v=123456789&ref=share&utm_x=1');
  assert.equal(w.ok, true);
  assert.equal(w.platform, 'facebook');
  assert.equal(w.url, 'https://facebook.com/watch?v=123456789');
  assert.equal(w.format, 'reel');
  assert.equal(parseLink('https://www.facebook.com/oxxila.pharma/posts/pfbid0abc?__cft__=1').url, 'https://facebook.com/oxxila.pharma/posts/pfbid0abc');
  assert.equal(parseLink('https://fb.watch/abCdEf/').url, 'https://fb.watch/abCdEf');
  assert.equal(parseLink('https://facebook.com/reel/987654321/').format, 'reel');
  assert.equal(isValidLink('https://facebook.com/'), false);
  assert.equal(isValidLink('https://facebook.com/some.page'), false); // a profile
  assert.equal(isValidLink('https://facebook.com/watch/'), false); // no video id
});

test('tiktok and others', () => {
  const t = parseLink('https://www.tiktok.com/@sara/video/7300000000000000000?is_from_webapp=1');
  assert.equal(t.platform, 'tiktok');
  assert.equal(t.url, 'https://tiktok.com/@sara/video/7300000000000000000');
  assert.equal(t.externalId, '7300000000000000000');
  assert.equal(isValidLink('https://tiktok.com/@sara'), false);
  assert.equal(isValidLink('https://vm.tiktok.com/ZMabc123/'), true);
  const o = parseLink('https://www.YouTube.com/shorts/abc123?feature=share');
  assert.equal(o.platform, 'other');
  assert.equal(o.url, 'https://youtube.com/shorts/abc123');
});

test('format: a clear link wins over a wrong choice, story stays story', () => {
  const reel = parseLink('https://instagram.com/reel/ABCDE12345');
  assert.equal(resolveFormat(reel, 'post'), 'post'); // the partner can say post for a reel link (carousel of video)
  assert.equal(resolveFormat(reel, undefined), 'reel');
  assert.equal(resolveFormat(parseLink('https://instagram.com/p/ABCDE12345'), undefined), 'post');
  assert.equal(resolveFormat(parseLink('https://instagram.com/stories/a.b/12345'), 'reel'), 'story');
  assert.equal(resolveFormat(parseLink('https://example.com/x'), undefined), 'post');
});

test('handles', () => {
  assert.equal(normalizeHandle('@Sara.Skin'), 'sara.skin');
  assert.equal(normalizeHandle('https://www.instagram.com/Sara.Skin/?hl=ar'), 'sara.skin');
  assert.equal(normalizeHandle('instagram.com/sara_skin'), 'sara_skin');
  assert.equal(normalizeHandle('  '), '');
  assert.equal(normalizeHandle('not a handle!'), '');
});
