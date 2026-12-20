// src/services/partners/requestMemo.js — answers shared inside one request.
//
// A dashboard request often asks the same question twice (the challenges tab recounts the awards and then shows
// the same counts). `memo` keeps the first answer for the rest of that request only, so nothing is ever reused
// across requests. Outside a request (jobs, scripts) it just runs the function.
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

/** Express middleware: one memo per request. */
export const withRequestMemo = (req, res, next) => store.run(new Map(), next);

export const memo = (key, fn) => {
  const cache = store.getStore();
  if (!cache) return fn();
  if (!cache.has(key)) {
    const pending = Promise.resolve().then(fn);
    cache.set(key, pending);
    pending.catch(() => cache.delete(key));
  }
  return cache.get(key);
};
