import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAILURES_TO_DOWN, graph, isNotFound, nextHealth, recordOutcome, resetFailureRun } from '../src/services/partners/content/metaClient.js';

const store = () => {
  const s = { health: { ok: true, lastOkAt: null, lastError: '' }, downCalls: 0 };
  return {
    s,
    deps: {
      load: async () => s.health,
      save: async (h) => {
        s.health = h;
      },
      notifyDown: async () => {
        s.downCalls += 1;
      },
    },
  };
};

const fakeFetch = (status, body, seen = []) => async (url, init) => {
  seen.push({ url: String(url), method: init?.method });
  return { ok: status >= 200 && status < 300, status, statusText: 'x', json: async () => body };
};

test('health: success keeps ok; a token error (190) switches off at once; 3 failures in a row switch off', () => {
  const up = { ok: true };
  assert.equal(nextHealth(up, { ok: true }, 0).health.ok, true);
  const tokenFail = nextHealth(up, { ok: false, code: 190, message: 'bad token' }, 0);
  assert.equal(tokenFail.health.ok, false);
  assert.equal(tokenFail.wentDown, true);
  let h = up;
  let n = 0;
  let wentDown = 0;
  for (let i = 0; i < FAILURES_TO_DOWN; i += 1) {
    const r = nextHealth(h, { ok: false, code: 2, message: 'temporary' }, n);
    h = r.health;
    n = r.failures;
    wentDown += r.wentDown ? 1 : 0;
    if (i < FAILURES_TO_DOWN - 1) assert.equal(h.ok, true); // not yet
  }
  assert.equal(h.ok, false);
  assert.equal(wentDown, 1);
  const back = nextHealth(h, { ok: true }, n);
  assert.equal(back.health.ok, true);
  assert.equal(back.recovered, true);
  assert.equal(back.failures, 0);
  assert.equal(isNotFound({ code: 100, error_subcode: 33, message: 'x' }), true);
  assert.equal(isNotFound({ code: 100, subcode: 24, message: 'x' }), true);
  assert.equal(isNotFound({ code: 190, message: 'expired' }), false);
});

test('a bad token → health false, partners told exactly once for the outage; recovery clears it', async () => {
  resetFailureRun();
  const { s, deps } = store();
  const seen = [];
  const bad = fakeFetch(400, { error: { code: 190, message: 'Invalid OAuth access token.' } }, seen);
  await assert.rejects(() => graph('123', { fields: 'id' }, { token: 'definitely-wrong', fetchImpl: bad, deps }), (e) => e.name === 'MetaError' && e.code === 190);
  assert.equal(s.health.ok, false);
  assert.equal(s.downCalls, 1);
  assert.match(s.health.lastError, /190/);
  // more failures during the same outage: no second notice
  await assert.rejects(() => graph('123', {}, { token: 'definitely-wrong', fetchImpl: bad, deps }));
  await assert.rejects(() => graph('123', {}, { token: 'definitely-wrong', fetchImpl: bad, deps }));
  assert.equal(s.downCalls, 1);
  // only GET requests ever
  assert.ok(seen.every((r) => r.method === 'GET'));
  // the token never travels in an error message
  await assert.rejects(() => graph('123', {}, { token: 'secret-token-xyz', fetchImpl: bad, deps }), (e) => !String(e.message).includes('secret-token-xyz'));
  // a good call brings it back, and a new outage notifies again
  const good = fakeFetch(200, { id: '123' });
  await graph('123', {}, { token: 'fine', fetchImpl: good, deps });
  assert.equal(s.health.ok, true);
  await assert.rejects(() => graph('123', {}, { token: 'bad2', fetchImpl: bad, deps }));
  assert.equal(s.downCalls, 2);
});

test('network failures count in a row; "does not exist" is not a failure', async () => {
  resetFailureRun();
  const { s, deps } = store();
  const down = async () => {
    throw new Error('ECONNRESET');
  };
  for (let i = 0; i < FAILURES_TO_DOWN; i += 1) await assert.rejects(() => graph('1', {}, { token: 't', fetchImpl: down, deps }));
  assert.equal(s.health.ok, false);
  assert.equal(s.downCalls, 1);
  await graph('1', {}, { token: 't', fetchImpl: fakeFetch(200, {}), deps });
  resetFailureRun();
  const gone = fakeFetch(400, { error: { code: 100, error_subcode: 33, message: 'Object does not exist' } });
  await assert.rejects(() => graph('1', {}, { token: 't', fetchImpl: gone, deps }), (e) => e.notFound === true);
  assert.equal(s.health.ok, true); // Meta answered: the link works
});

test('recordOutcome never throws', async () => {
  const r = await recordOutcome({ ok: false, message: 'x' }, { load: async () => { throw new Error('db down'); }, save: async () => {}, notifyDown: async () => {} });
  assert.equal(r, null);
});

test('no token → a clear error and nothing is sent', async () => {
  const seen = [];
  await assert.rejects(() => graph('1', {}, { token: '', fetchImpl: fakeFetch(200, {}, seen), deps: store().deps }), (e) => e.code === 'NO_TOKEN');
  assert.equal(seen.length, 0);
});
