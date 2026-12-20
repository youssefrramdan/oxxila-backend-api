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
