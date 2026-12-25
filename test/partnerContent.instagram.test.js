import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canAdopt, needsStatShots } from '../src/services/partners/content/content.js';
import { applyAccount, readAccount, shouldBeListed } from '../src/services/partners/content/metaAccount.js';
import { MetaError, isNotFound } from '../src/services/partners/content/metaClient.js';
import { pageToken } from '../src/services/partners/content/metaFacebook.js';
import { isMetaHost, download } from '../src/services/partners/content/metaFiles.js';
import { syncIgTags } from '../src/services/partners/content/metaInstagram.js';
import { missingAccounts, normalizeAccount } from '../src/services/partners/accounts.js';

const NOW = new Date('2026-12-25T12:00:00Z');
const daysAgo = (n) => new Date(+NOW - n * 86400000).toISOString();
const media = (code, age, extra = {}) => ({ id: `1${code}`, permalink: `https://www.instagram.com/reel/${code}/`, timestamp: daysAgo(age), media_type: 'VIDEO', like_count: 10, comments_count: 2, ...extra });
const account = (rows, paging) => async () => ({ business_discovery: { media: { data: rows, paging } } });

test('views come from the account, matched by the short code', async () => {
  const a = await readAccount('https://instagram.com/Sara.Skin/', { call: account([media('AAAAA1', 2, { view_count: 5000, media_url: 'https://x.fbcdn.net/v.mp4', thumbnail_url: 'https://x.fbcdn.net/t.jpg' })]) });
  assert.equal(a.state, 'ok');
  const c = { externalId: 'AAAAA1', stats: { likes: 3 }, statsSource: { likes: 'manual' }, missingAt: new Date() };
  assert.equal(applyAccount(c, a, NOW), true);
  assert.equal(c.stats.views, 5000);
  assert.equal(c.stats.likes, 3); // the team's number stays
  assert.equal(c.metaLook, 'ok');
  assert.equal(c.missingAt, null);
  assert.equal(c.mediaUrl, 'https://x.fbcdn.net/v.mp4');
});

test('a personal account is an answer, not a broken link', async () => {
  const error = { code: 110, error_subcode: 2207013, message: 'Invalid user id' };
  assert.equal(isNotFound(error), true); // so three of them never switch Meta off
  const a = await readAccount('sara', { call: async () => { throw new MetaError('Invalid user id', { code: 110, notFound: true }); } });
  assert.equal(a.state, 'personal');
  const c = { externalId: 'X', stats: { likes: 3 }, statsSource: { likes: 'meta' }, status: 'approved' };
  applyAccount(c, a, NOW);
  assert.deepEqual([c.metaLook, c.status, c.stats.likes, c.missingAt], ['personal', 'approved', 3, undefined]);
  await assert.rejects(() => readAccount('sara', { call: async () => { throw new MetaError('down', { code: 'NETWORK' }); } }));
  assert.equal((await readAccount('')).state, 'no_handle');
});

test('a post missing from the account never changes status, and an old one is not called missing', async () => {
  const full = Array.from({ length: 50 }, (_, i) => media(`CODE${String(i).padStart(3, '0')}`, i / 10));
  const a = await readAccount('sara', { call: account(full, { cursors: { after: 'x' } }) });
  const gone = { externalId: 'GONE1', status: 'approved', postedAt: daysAgo(1), stats: {}, statsSource: {} };
  applyAccount(gone, a, NOW);
  assert.equal(gone.status, 'approved');
  assert.equal(gone.metaLook, 'not_found');
  assert.equal(shouldBeListed(gone, a), true);
  assert.ok(!shouldBeListed({ postedAt: daysAgo(20) }, a)); // older than what we were shown
  assert.ok(!shouldBeListed({ postedAt: null }, a));
});

test('the tags sync reads every page of the last 30 days and nothing older', async () => {
  const pages = [
    { data: [media('NEW001', 1), media('NEW002', 5)], paging: { next: 'y', cursors: { after: 'p2' } } },
    { data: [media('NEW003', 29), media('OLD001', 31), media('OLD002', 40)], paging: { next: 'y', cursors: { after: 'p3' } } },
    { data: [media('OLD003', 60)] },
  ];
  let calls = 0;
  const saved = [];
  const r = await syncIgTags({ now: NOW, call: async () => pages[calls++], mark: async () => {}, ingest: async (d) => { saved.push(d.externalId); return { created: d.externalId !== 'NEW002', updated: true, content: { _id: d.externalId } }; } });
  assert.deepEqual(saved, ['NEW001', 'NEW002', 'NEW003']);
  assert.deepEqual([r.found, r.new, r.updated, r.complete, calls], [3, 2, 1, true, 2]);
  assert.ok(r.seen.has('NEW003') && !r.seen.has('OLD001'));
});

test('Facebook is read with the token of the page', async () => {
  assert.equal(await pageToken({ call: async (path, params) => (params.fields === 'access_token' ? { access_token: 'page-token' } : {}) }), 'page-token');
  await assert.rejects(() => pageToken({ call: async () => ({}) }), (e) => e.code === 'NO_PAGE_TOKEN');
});

test('files come only from Meta, and only pictures and videos', async () => {
  assert.equal(isMetaHost('https://instagram.fcai20-2.fna.fbcdn.net/v.mp4'), true);
  assert.equal(isMetaHost('https://scontent.cdninstagram.com/v.mp4'), true);
  assert.equal(isMetaHost('https://fbcdn.net.evil.com/v.mp4'), false);
  assert.equal(isMetaHost('http://x.fbcdn.net/v.mp4'), false);
  const answer = (type, status = 200) => async () => ({ ok: status === 200, status, headers: new Headers({ 'content-type': type }), arrayBuffer: async () => new Uint8Array([1, 2]).buffer });
  const link = 'https://x.fbcdn.net/v.mp4';
  assert.equal((await download(link, 1, { fetchImpl: answer('video/mp4') })).mime, 'video/mp4');
  assert.equal(await download(link, 1, { fetchImpl: answer('text/html') }), null);
  assert.equal(await download(link, 1, { fetchImpl: answer('video/mp4', 403) }), null); // the link ran out
  assert.equal(await download('https://localhost/x', 1, { fetchImpl: answer('video/mp4') }), null);
});

test('a link Meta found first is filled, not refused; a decided one, or somebody else’s, is refused', () => {
  const base = { source: 'meta_ig_tag', status: 'owner_unknown', partner: null, task: { kind: 'none' } };
  assert.equal(canAdopt(base, 'p1'), true);
  assert.equal(canAdopt({ ...base, status: 'awaiting_partner', partner: 'p1', task: { kind: 'campaign' } }, 'p1'), true);
  assert.equal(canAdopt({ ...base, status: 'in_review', partner: 'p1' }, 'p1'), true);
  assert.equal(canAdopt({ ...base, status: 'in_review', partner: 'p1', task: { kind: 'campaign' } }, 'p1'), false);
  assert.equal(canAdopt({ ...base, status: 'awaiting_partner', partner: 'p2' }, 'p1'), false);
  assert.equal(canAdopt({ ...base, status: 'approved', partner: 'p1' }, 'p1'), false);
  assert.equal(canAdopt({ ...base, source: 'partner_link', partner: 'p1', status: 'in_review' }, 'p1'), false);
});

test('a screen of the numbers is asked for unless Meta gives this account’s views', () => {
  const on = { partnersHub: { content: { meta: { enabled: true, igTags: true } } } };
  const before = process.env.META_SYSTEM_TOKEN;
  process.env.META_SYSTEM_TOKEN = 't';
  try {
    assert.equal(needsStatShots({ partner: { metaViews: true } }, 'instagram', on), false);
    assert.equal(needsStatShots({ partner: { metaViews: false } }, 'instagram', on), true);
    assert.equal(needsStatShots({ partner: { metaViews: true } }, 'tiktok', on), true);
    assert.equal(needsStatShots({ partner: { metaViews: true } }, 'instagram', {}), true);
  } finally {
    if (before === undefined) delete process.env.META_SYSTEM_TOKEN;
    else process.env.META_SYSTEM_TOKEN = before;
  }
});

test('accounts: a name, @name or a link become one form; posts and other sites are refused', () => {
  const ig = (v) => normalizeAccount('instagram', v);
  for (const v of ['Sara.Skin', '@sara.skin', 'instagram.com/sara.skin', 'https://www.instagram.com/sara.skin/?hl=ar', 'https://instagram.com/sara.skin/reels/']) assert.equal(ig(v), 'sara.skin', v);
  for (const v of ['', 'https://instagram.com/reel/CxYz123/', 'https://instagram.com/p/CxYz123/', 'https://tiktok.com/@sara', 'سارة', 'sara skin', 'https://instagram.com/']) assert.equal(ig(v), '', v);
  const fb = (v) => normalizeAccount('facebook', v);
  assert.equal(fb('https://www.facebook.com/sara.ahmed'), 'sara.ahmed');
  assert.equal(fb('https://m.facebook.com/profile.php?id=100012345678&mibextid=abc'), 'profile.php?id=100012345678');
  assert.equal(fb('https://www.facebook.com/people/Sara-Ahmed/100012345678/'), 'profile.php?id=100012345678');
  assert.equal(fb('https://www.facebook.com/share/1AbCdEfG2h/?mibextid=wwXIfr'), 'share/1AbCdEfG2h');
  assert.equal(fb('profile.php?id=100012345678'), 'profile.php?id=100012345678');
  for (const v of ['https://facebook.com/share/p/1AbCdEfG2h/', 'https://facebook.com/groups/123', 'https://facebook.com/sara/posts/123', 'https://evil.com/sara']) assert.equal(fb(v), '', v);
  assert.equal(normalizeAccount('tiktok', 'https://www.tiktok.com/@sara.skin?_t=1'), 'sara.skin');
  assert.equal(normalizeAccount('tiktok', 'https://www.tiktok.com/@sara/video/123'), '');
  assert.deepEqual(missingAccounts({ partner: { instagram: 'sara' } }), ['facebook']);
  assert.deepEqual(missingAccounts({ partner: { instagram: 'sara', facebook: 'sara.a' } }), []);
});
