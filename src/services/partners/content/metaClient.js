// src/services/partners/content/metaClient.js
//
// The one door to the Meta Graph API. READ-ONLY: this file only ever sends GET requests.
// Every call records the health of the link (settings.partnersHub.content.meta.health); three failures
// in a row, or a token error, switch it to "down" once and tell partners with open tasks.
import LoyaltySettings from '../../../models/LoyaltySettings.js';
import logger from '../../../config/logger.js';

const base = () => `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v23.0'}`;
export const igUserId = () => process.env.META_IG_USER_ID || '17841479709731973';
export const pageId = () => process.env.META_PAGE_ID || '789173910956650';
export const tokenSet = () => Boolean(process.env.META_SYSTEM_TOKEN);

/** Graph codes that mean the token or its permissions are wrong. */
export const TOKEN_CODES = [190, 10, 200];
export const FAILURES_TO_DOWN = 3;

export class MetaError extends Error {
  constructor(message, { code = null, subcode = null, status = null, notFound = false } = {}) {
    super(message);
    this.name = 'MetaError';
    this.code = code;
    this.subcode = subcode;
    this.status = status;
    this.notFound = notFound;
  }
}

/** Meta answered "there is no such thing": an object (100 with 33 / 24) or a professional account (110, e.g. a personal one). */
export const isNotFound = (error) =>
  Boolean(error) && ((Number(error.code) === 100 && [33, 24].includes(Number(error.error_subcode ?? error.subcode))) || Number(error.code) === 110 || /does not exist/i.test(error.message || ''));

/**
 * Pure: the next health after one call. `failures` is the run of failures so far.
 * Returns { health, failures, wentDown, recovered }.
 */
export const nextHealth = (health, outcome, failures, now = new Date()) => {
  const was = health?.ok !== false;
  if (outcome.ok) {
    return { health: { ...health, ok: true, lastOkAt: now }, failures: 0, wentDown: false, recovered: !was };
  }
  const run = failures + 1;
  const tokenProblem = TOKEN_CODES.includes(Number(outcome.code));
  const ok = !(run >= FAILURES_TO_DOWN || tokenProblem);
  return {
    health: { ...health, ok, lastError: String(outcome.message || 'Meta error').slice(0, 200), lastErrorAt: now },
    failures: run,
    wentDown: was && !ok,
    recovered: false,
  };
};

let failureRun = 0;
export const resetFailureRun = () => {
  failureRun = 0;
};

const defaultDeps = {
  load: async () => (await LoyaltySettings.getSingleton()).partnersHub?.content?.meta?.health?.toObject?.() ?? { ok: true },
  save: async (h) =>
    LoyaltySettings.updateOne(
      { singletonKey: 'main' },
      { $set: { 'partnersHub.content.meta.health.ok': h.ok, 'partnersHub.content.meta.health.lastOkAt': h.lastOkAt ?? null, 'partnersHub.content.meta.health.lastError': h.lastError ?? '', 'partnersHub.content.meta.health.lastErrorAt': h.lastErrorAt ?? null } }
    ),
  notifyDown: async () => {
    const { notifyMetaDown } = await import('./content.js');
    return notifyMetaDown();
  },
};

/** Record one call's outcome. `deps` lets tests use a fake store and a fake notifier. */
export const recordOutcome = async (outcome, deps = defaultDeps) => {
  try {
    const current = await deps.load();
    const result = nextHealth(current, outcome, failureRun);
    failureRun = result.failures;
    await deps.save(result.health);
    if (result.wentDown) await deps.notifyDown(result.health);
    return result;
  } catch (error) {
    logger.error(`Meta health update failed: ${error.message}`);
    return null;
  }
};

/**
 * GET {path}?params. Throws MetaError. `token` / `fetchImpl` / `deps` can be passed for tests.
 * A "does not exist" answer counts as a working link (the question was answered), not a failure.
 */
export const graph = async (path, params = {}, { token = process.env.META_SYSTEM_TOKEN, fetchImpl = fetch, deps = defaultDeps, record = true } = {}) => {
  if (!token) throw new MetaError('META_SYSTEM_TOKEN is not set', { code: 'NO_TOKEN' });
  const url = new URL(`${base()}/${String(path).replace(/^\//, '')}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  url.searchParams.set('access_token', token);
  let body = {};
  let res;
  try {
    res = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(20000) });
    body = await res.json().catch(() => ({}));
  } catch (error) {
    if (record) await recordOutcome({ ok: false, message: `Network: ${error.message}` }, deps);
    throw new MetaError(`Network: ${error.message}`, { code: 'NETWORK' });
  }
  if (!res.ok || body.error) {
    const e = body.error || {};
    const notFound = isNotFound(e);
    const error = new MetaError(String(e.message || res.statusText || 'Meta error').slice(0, 300), { code: e.code ?? res.status, subcode: e.error_subcode ?? null, status: res.status, notFound });
    if (record) await recordOutcome(notFound ? { ok: true } : { ok: false, code: error.code, message: `${error.code}: ${error.message}` }, deps);
    throw error;
  }
  if (record) await recordOutcome({ ok: true }, deps);
  return body;
};
