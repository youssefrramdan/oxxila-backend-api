import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { applyRead, parseAiResponse, toCount } from '../src/services/partners/content/ai.js';
import { mapFbMention, codeCandidates } from '../src/services/partners/content/metaFacebook.js';
import { igFormat, mapIgMedia } from '../src/services/partners/content/metaInstagram.js';
import { verifyHandshake, verifySignature } from '../src/services/partners/content/metaStories.js';
import { mergeStats } from '../src/services/partners/content/stats.js';

test('toCount reads the ways a screenshot writes numbers', () => {
  assert.equal(toCount(1234), 1234);
  assert.equal(toCount('1,234'), 1234);
  assert.equal(toCount('12.5K'), 12500);
  assert.equal(toCount('3.4M'), 3400000);
  assert.equal(toCount('١٢٣٤'), 1234);
  assert.equal(toCount(null), null);
  assert.equal(toCount('lots'), null);
  assert.equal(toCount(-5), null);
});

test('AI answer parser: fake JSON, fences, nulls, junk', () => {
  const ok = parseAiResponse('{"views": 12500, "reach": "8,100", "likes": 640, "comments": null, "shares": 12, "saves": "1.2K"}', 'reel');
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.stats, { views: 12500, reach: 8100, likes: 640, shares: 12, saves: 1200 });
  assert.deepEqual(ok.unclear, ['comments']); // not shown → stays empty and is listed
  const fenced = parseAiResponse('```json\n{"views": 5, "reach": 4, "replies": 0, "shares": 1, "linkClicks": null}\n```', 'story');
  assert.deepEqual(fenced.stats, { views: 5, reach: 4, replies: 0, shares: 1 });
  assert.deepEqual(fenced.unclear, ['linkClicks']);
  const extra = parseAiResponse('Here you go: {"views": 9, "secret": 1} thanks', 'reel');
  assert.equal(extra.stats.views, 9);
  assert.equal('secret' in extra.stats, false); // only the keys we asked for
  const junk = parseAiResponse('I cannot read this image', 'reel');
  assert.equal(junk.ok, false);
  assert.ok(junk.unclear.length > 0);
  assert.equal(parseAiResponse('{bad json', 'reel').ok, false);
});

test('merge: manual beats meta beats ai; ai only fills empty or ai numbers', () => {
  // empty → ai fills
  let r = mergeStats({}, {}, { views: 100, likes: 10 }, 'ai');
  assert.deepEqual(r.stats, { views: 100, likes: 10 });
  assert.deepEqual(r.statsSource, { views: 'ai', likes: 'ai' });
  // a newer AI read replaces an AI number
  r = mergeStats(r.stats, r.statsSource, { views: 120 }, 'ai');
  assert.equal(r.stats.views, 120);
  // meta overwrites ai
  r = mergeStats(r.stats, r.statsSource, { likes: 55 }, 'meta');
  assert.equal(r.stats.likes, 55);
  assert.equal(r.statsSource.likes, 'meta');
  // ai can NOT overwrite meta
  r = mergeStats(r.stats, r.statsSource, { likes: 999 }, 'ai');
  assert.equal(r.stats.likes, 55);
  // manual overwrites anything; then neither meta nor ai can touch it
  r = mergeStats(r.stats, r.statsSource, { likes: 60, views: 130 }, 'manual');
  assert.deepEqual([r.stats.likes, r.stats.views], [60, 130]);
  r = mergeStats(r.stats, r.statsSource, { likes: 1, views: 2 }, 'meta');
  assert.deepEqual([r.stats.likes, r.stats.views], [60, 130]);
  r = mergeStats(r.stats, r.statsSource, { likes: 3, views: 4 }, 'ai');
  assert.deepEqual([r.stats.likes, r.stats.views], [60, 130]);
  // null / junk never erases a number
  r = mergeStats(r.stats, r.statsSource, { likes: null, views: 'x', shares: undefined }, 'manual');
  assert.deepEqual([r.stats.likes, r.stats.views], [60, 130]);
  // inputs are not mutated
  const stats = { views: 1 };
  const src = { views: 'manual' };
  mergeStats(stats, src, { views: 2 }, 'ai');
  assert.deepEqual([stats, src], [{ views: 1 }, { views: 'manual' }]);
});

test('applyRead: AI fills only what is empty and lists what is still unclear', () => {
  const content = { stats: { views: 50, likes: null }, statsSource: { views: 'manual' } };
  const parsed = parseAiResponse('{"views": 900, "reach": 400, "likes": 30, "comments": null, "shares": 2, "saves": null}', 'reel');
  const r = applyRead(content, parsed);
  assert.equal(r.stats.views, 50); // manual kept
  assert.equal(r.stats.reach, 400);
  assert.equal(r.stats.likes, 30);
  assert.deepEqual(r.unclear.sort(), ['comments', 'saves']);
});

test('Instagram media → content data', () => {
  assert.equal(igFormat({ media_product_type: 'REELS' }), 'reel');
  assert.equal(igFormat({ media_product_type: 'STORY' }), 'story');
  assert.equal(igFormat({ media_product_type: 'FEED' }), 'post');
  const d = mapIgMedia({ id: '1789', username: 'Sara.Skin', permalink: 'https://www.instagram.com/reel/CxYz123abc/', media_product_type: 'REELS', timestamp: '2026-12-01T10:00:00+0000', like_count: 40, comments_count: 3, caption: 'hi' });
  assert.equal(d.url, 'https://www.instagram.com/reel/CxYz123abc/');
  assert.equal(d.externalId, 'CxYz123abc'); // the shortcode, same as a partner's pasted link
  assert.equal(d.metaId, '1789');
  assert.equal(d.authorHandle, '@sara.skin');
  assert.deepEqual(d.stats, { likes: 40, comments: 3 });
  assert.equal(d.source, 'meta_ig_tag');
});

test('Facebook mention → content data (mock payload only)', () => {
  const d = mapFbMention({ id: '55_66', message: 'love it with code SARA10 !', created_time: '2026-12-02T09:00:00+0000', permalink_url: 'https://www.facebook.com/sara.k/posts/pfbid0xyz', from: { id: '9988', name: 'Sara' } });
  assert.equal(d.platform, 'facebook');
  assert.equal(d.authorHandle, '9988');
  assert.equal(d.source, 'meta_fb_mention');
  assert.equal(d.format, 'post');
  assert.ok(codeCandidates('love it with code sara10 !').includes('SARA10'));
});

test('story webhook: signature and handshake', () => {
  const body = Buffer.from('{"entry":[]}');
  const good = `sha256=${crypto.createHmac('sha256', 'secret').update(body).digest('hex')}`;
  assert.equal(verifySignature(body, good, 'secret'), true);
  assert.equal(verifySignature(body, good, 'other'), false);
  assert.equal(verifySignature(body, 'sha256=00', 'secret'), false);
  assert.equal(verifySignature(body, undefined, 'secret'), false);
  assert.equal(verifySignature(body, good, ''), false);
  assert.equal(verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': 't', 'hub.challenge': '123' }, 't'), '123');
  assert.equal(verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': 'x', 'hub.challenge': '123' }, 't'), null);
  assert.equal(verifyHandshake({ 'hub.mode': 'subscribe', 'hub.verify_token': 'x' }, undefined), null);
});
