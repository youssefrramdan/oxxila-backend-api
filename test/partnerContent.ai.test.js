import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AI_REASONS, AiError, DEFAULT_MODEL, callGemini, failureReason, modelOf, readContent, statShotsOf, takeRead } from '../src/services/partners/content/ai.js';
import { missingWhy } from '../src/services/partners/content/stats.js';

const content = (extra = {}) => ({ _id: 'c1', format: 'reel', stats: {}, statsSource: {}, statShots: ['a', 'b'], screenshot: null, ai: {}, saved: 0, async save() { this.saved += 1; }, ...extra });
const files = { load: async (ids) => ids.map((id) => ({ _id: id, mime: 'image/png' })), bytes: async () => Buffer.from('x') };
const says = (text) => async () => text;

test('a read is only a suggestion: the numbers of the content do not move', async () => {
  const c = content({ stats: { likes: 7 }, statsSource: { likes: 'manual' } });
  let sent = 0;
  await readContent(c, { ...files, callImpl: async ({ images }) => { sent = images.length; return '{"isStats":true,"views":12500,"likes":900,"comments":null}'; } });
  assert.equal(sent, 2); // every picture goes in one call
  assert.deepEqual(c.stats, { likes: 7 });
  assert.equal(c.ai.status, 'done');
  assert.deepEqual(c.ai.proposed, { views: 12500, likes: 900 });
  assert.ok(c.ai.unclear.includes('comments')); // a partial read keeps what it read and marks the rest
  assert.equal(c.saved, 1);
});

test('every failure says why, and touches no number', async () => {
  const cases = [
    [says('{"isStats":false,"views":null}'), 'not_stats'],
    [says('{"isStats":true,"views":null}'), 'unclear'],
    [says('sorry'), 'bad_answer'],
    [async () => { throw new AiError('network', 'x'); }, 'network'],
    [async () => { throw new AiError('daily_limit', 'x'); }, 'daily_limit'],
  ];
  for (const [callImpl, reason] of cases) {
    const c = content({ stats: { views: 3 }, statsSource: { views: 'meta' } });
    await readContent(c, { ...files, callImpl });
    assert.equal(c.ai.status, 'failed');
    assert.equal(c.ai.reason, reason);
    assert.equal(c.ai.proposed, null);
    assert.deepEqual(c.stats, { views: 3 });
    assert.ok(AI_REASONS.includes(reason));
  }
  const none = content({ statShots: [] });
  await readContent(none, { ...files, callImpl: says('{}') });
  assert.equal(none.ai.reason, 'no_file');
});

test("Google's answers become our reasons; the key never travels in an error", async () => {
  assert.equal(failureReason(429, 'quota'), 'daily_limit');
  assert.equal(failureReason(400, 'API key not valid. Please pass a valid API key.'), 'bad_key');
  assert.equal(failureReason(403), 'bad_key');
  assert.equal(failureReason(404), 'bad_model');
  assert.equal(failureReason(503), 'busy');
  const before = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'secret-key-1';
  try {
    const images = [{ mime: 'image/png', bytes: Buffer.from('x') }];
    const down = async () => { throw new Error('ECONNRESET'); };
    await assert.rejects(() => callGemini({ images, format: 'reel', model: 'm', fetchImpl: down }), (e) => e.reason === 'network');
    const denied = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'API key not valid' } }) });
    await assert.rejects(() => callGemini({ images, format: 'reel', model: 'm', fetchImpl: denied }), (e) => e.reason === 'bad_key' && !e.message.includes('secret-key-1'));
  } finally {
    if (before === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = before;
  }
});

test('the old default model is closed to new projects', () => {
  assert.equal(modelOf({ model: 'gemini-2.5-flash-lite' }), DEFAULT_MODEL);
  assert.equal(modelOf(undefined), DEFAULT_MODEL);
  assert.equal(modelOf({ model: 'gemini-9' }), 'gemini-9');
});

test('taking the read: untouched = ai, edited or against Meta = the team, and a number the team wrote stays', () => {
  const c = { stats: { likes: 55, saves: 9 }, statsSource: { likes: 'meta', saves: 'manual' }, ai: { proposed: { views: 900, reach: 400, likes: 60, saves: 1 } } };
  const r = takeRead(c, { views: 900, reach: 410, likes: 60, saves: 1 });
  assert.deepEqual(r.stats, { likes: 60, saves: 9, views: 900, reach: 410 });
  assert.deepEqual(r.statsSource, { likes: 'manual', saves: 'manual', views: 'ai', reach: 'manual' });
  // the same number as Meta's stays Meta's
  assert.equal(takeRead({ ...c, ai: { proposed: { likes: 55 } } }, { likes: 55 }).statsSource.likes, 'meta');
});

test('deliveries sent the old way (one screenshot) still have their picture', () => {
  assert.deepEqual(statShotsOf({ screenshot: 's1' }), ['s1']);
  assert.deepEqual(statShotsOf({ screenshot: 's1', statShots: ['s2', 's1'] }), ['s2', 's1']);
});

test('every missing number has its reason', () => {
  const ig = { platform: 'instagram', format: 'reel', stats: { likes: 4 } };
  assert.deepEqual(missingWhy({ ...ig, metaLook: 'personal' }), { views: 'personal', reach: 'private', comments: 'personal', shares: 'private', saves: 'private' });
  assert.equal(missingWhy({ ...ig, metaLook: 'ok' }).views, 'hidden');
  assert.equal(missingWhy({ ...ig, metaLook: 'not_found' }).views, 'not_found');
  assert.equal(missingWhy(ig, { metaOn: true }).views, 'waiting');
  assert.equal(missingWhy(ig).views, 'off');
  assert.equal(missingWhy({ platform: 'tiktok', format: 'reel', stats: {} }).views, 'tiktok');
  assert.equal(missingWhy({ platform: 'instagram', format: 'story', stats: {} }).views, 'story');
});
