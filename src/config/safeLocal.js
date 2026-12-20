// src/config/safeLocal.js
//
// SAFE_LOCAL=true: a developer machine pointed at the live database. Nothing runs on its own —
// no scheduled jobs, no startup writes, no index builds, no email except to SAFE_LOCAL_EMAILS
// (the rest is saved in logs/mail). Clicks in the app still change the connected data.
//
//   node --env-file=.env.prodlocal src/server.js
export const isSafeLocal = () => process.env.SAFE_LOCAL === 'true';

/** SAFE_LOCAL_EMAILS=a@x.com,b@x.com: the only addresses that still get real email in safe local. */
export const mayEmailInSafeLocal = (address) =>
  (process.env.SAFE_LOCAL_EMAILS || '')
    .toLowerCase()
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean)
    .includes(String(address || '').trim().toLowerCase());
