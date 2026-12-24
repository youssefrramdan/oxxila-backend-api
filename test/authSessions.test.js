// How long a login lasts: "keep me signed in", the team, and shoppers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import jwt from 'jsonwebtoken';
import { SESSION_KINDS, cookieOptions, generateRefreshToken, sessionCookie, sessionExpiry, sessionKind } from '../src/utils/auth/tokens.js';

process.env.JWT_REFRESH_SECRET ??= 'test-only';
const HOUR = 60 * 60 * 1000;
const lifeOf = (token) => {
  const { iat, exp } = jwt.decode(token);
  return (exp - iat) * 1000;
};

test('only a ticked box gives a long login; an admin without it is not kept', () => {
  assert.equal(sessionKind({ role: 'admin', remember: true }), 'remember');
  assert.equal(sessionKind({ role: 'admin', remember: false }), 'browser');
  assert.equal(sessionKind({ role: 'admin' }), 'browser');
  assert.equal(sessionKind({ role: 'user', remember: true }), 'remember');
  assert.equal(sessionKind({ role: 'user' }), 'standard');
});

test('the token, the stored login and the cookie agree on the time', () => {
  for (const [kind, hours] of [['standard', 7 * 24], ['remember', 30 * 24], ['browser', 12]]) {
    assert.equal(lifeOf(generateRefreshToken('u1', kind)), hours * HOUR, kind);
    assert.ok(Math.abs(sessionExpiry(kind) - Date.now() - hours * HOUR) < 1000, kind);
    assert.equal(sessionCookie(kind).maxAge, SESSION_KINDS[kind].untilClosed ? undefined : hours * HOUR, kind);
  }
});

test('a login saved before this, without a kind, keeps its 7 days', () => {
  assert.equal(lifeOf(generateRefreshToken('u1', undefined)), 7 * 24 * HOUR);
  assert.deepEqual(sessionCookie(undefined), cookieOptions);
});

test('every kind keeps the cookie away from scripts and other sites', () => {
  for (const kind of Object.keys(SESSION_KINDS)) {
    const { httpOnly, sameSite, path } = sessionCookie(kind);
    assert.deepEqual({ httpOnly, sameSite, path }, { httpOnly: true, sameSite: cookieOptions.sameSite, path: '/api/v1/auth' });
  }
});
