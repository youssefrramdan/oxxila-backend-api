// src/middlewares/rateLimit.middleware.js
//
// Small in-memory limiter for public forms and logins (the API runs as one process). Counts per
// key inside a fixed window. Nothing is stored, so a restart clears it.
import ApiError from '../utils/apiError.js';

const MAX_KEYS = 20000;

/**
 * @param {object} o
 * @param {number} o.max       requests allowed per window
 * @param {number} o.windowMs
 * @param {(req) => string} [o.key]      default: the caller's IP
 * @param {boolean} [o.failuresOnly]     successful answers give the attempt back
 */
export const rateLimit = ({ max, windowMs, key = (req) => req.ip, failuresOnly = false }) => {
  const hits = new Map();
  const sweep = (now) => {
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    if (hits.size > MAX_KEYS) hits.clear();
  };
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > MAX_KEYS) sweep(now);
    const id = key(req);
    let row = hits.get(id);
    if (!row || row.resetAt <= now) {
      row = { count: 0, resetAt: now + windowMs };
      hits.set(id, row);
    }
    if (row.count >= max) {
      const seconds = Math.ceil((row.resetAt - now) / 1000);
      res.set('Retry-After', String(seconds));
      return next(new ApiError('Too many attempts. Please wait and try again.', 429, { code: 'TOO_MANY', details: { seconds } }));
    }
    row.count += 1;
    if (failuresOnly) {
      res.on('finish', () => {
        if (res.statusCode < 400) row.count = Math.max(0, row.count - 1);
      });
    }
    next();
  };
};
