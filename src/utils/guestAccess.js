// src/utils/guestAccess.js: lets a shopper without an account open their own order. The key is
// derived from the id and a server secret, so it is never stored and an id alone opens nothing.
import crypto from 'node:crypto';

const secret = () => {
  const value = process.env.GUEST_ORDER_SECRET || process.env.JWT_REFRESH_SECRET;
  if (!value) throw new Error('JWT_REFRESH_SECRET is not set');
  return value;
};

/** @param kind 'order' | 'payment' */
export const guestKey = (kind, id) =>
  crypto.createHmac('sha256', secret()).update(`guest-${kind}:${id}`).digest('base64url');

export const isGuestKey = (kind, id, key) => {
  const expected = Buffer.from(guestKey(kind, id));
  const actual = Buffer.from(String(key ?? ''));
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
};
