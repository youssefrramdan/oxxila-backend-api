// src/services/partners/content/stats.js
//
// Numbers of a content: who may write which one. manual (the team) beats meta, meta beats ai,
// ai only fills what is empty or was written by ai. Pure.
export const STAT_KEYS = ['views', 'reach', 'likes', 'comments', 'shares', 'saves', 'replies', 'linkClicks'];

/** The numbers worth asking for, per format. */
export const RELEVANT = {
  reel: ['views', 'reach', 'likes', 'comments', 'shares', 'saves'],
  post: ['reach', 'likes', 'comments', 'shares', 'saves', 'views'],
  story: ['views', 'reach', 'replies', 'shares', 'linkClicks'],
};

const RANK = { ai: 1, meta: 2, manual: 3 };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

/**
 * Merge `incoming` numbers from `from` ('ai' | 'meta' | 'manual') into the current ones.
 * Returns { stats, statsSource, changed: [keys] } (new objects, the inputs are not touched).
 */
export const mergeStats = (stats, statsSource, incoming, from) => {
  const nextStats = { ...(stats ?? {}) };
  const nextSource = { ...(statsSource ?? {}) };
  const changed = [];
  for (const key of STAT_KEYS) {
    const value = num(incoming?.[key]);
    if (value === null) continue;
    const have = num(nextStats[key]);
    const haveRank = RANK[nextSource[key]] ?? (have === null ? 0 : 1);
    if (have !== null && haveRank > RANK[from]) continue; // never overwrite a stronger source
    if (have === value && nextSource[key] === from) continue;
    nextStats[key] = value;
    nextSource[key] = from;
    changed.push(key);
  }
  return { stats: nextStats, statsSource: nextSource, changed };
};

/** Numbers a post never shows to other accounts, whatever kind it is. */
const PRIVATE = ['reach', 'shares', 'saves', 'replies', 'linkClicks'];

/**
 * Why each missing number is missing: { views: 'personal', saves: 'private', … }. A key with a number is left out.
 *   tiktok | facebook | other | story — Meta does not read these.   private — only its owner sees it.
 *   personal — a personal Instagram account.   no_handle — the partner has no account saved.
 *   not_found — not among the account's posts.   hidden — the account hides it.   off / waiting — Meta is off / did not look yet.
 */
export const missingWhy = (c, { metaOn = false } = {}) => {
  const out = {};
  for (const key of RELEVANT[c.format] ?? RELEVANT.reel) {
    if (num(c.stats?.[key]) !== null) continue;
    if (c.platform !== 'instagram') out[key] = c.platform;
    else if (c.format === 'story') out[key] = 'story';
    else if (PRIVATE.includes(key)) out[key] = 'private';
    else if (c.metaLook === 'ok') out[key] = 'hidden';
    else if (c.metaLook) out[key] = c.metaLook;
    else out[key] = metaOn ? 'waiting' : 'off';
  }
  return out;
};
