// src/utils/auth/tokens.js
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { normalizePermissions } from '../../constants/adminTabs.js';

const HOUR = 60 * 60 * 1000;
export const REFRESH_TTL_MS = 7 * 24 * HOUR;
const REMEMBER_TTL_MS = 30 * 24 * HOUR;
const ADMIN_TTL_MS = 12 * HOUR;

/**
 * How long a login lasts since it was last used. "Keep me signed in" is 30 days. A team member who did not tick it is
 * signed out when the browser closes, or after 12 hours without use; a shopper stays for 7 days as before.
 */
export const SESSION_KINDS = {
  standard: { ttl: REFRESH_TTL_MS },
  remember: { ttl: REMEMBER_TTL_MS },
  browser: { ttl: ADMIN_TTL_MS, untilClosed: true },
};
export const sessionKind = ({ role, remember }) => (remember ? 'remember' : role === 'admin' ? 'browser' : 'standard');
const kindOf = (name) => SESSION_KINDS[name] ?? SESSION_KINDS.standard;
export const RESET_TOKEN_TTL_MIN = 60;

export const generateAccessToken = (userId) =>
  jwt.sign({ userId }, process.env.JWT_ACCESS_SECRET, { expiresIn: '15m' });

// jwtid: two logins in the same second would otherwise sign the same token and hit the unique index.
export const generateRefreshToken = (userId, kind = 'standard') =>
  jwt.sign({ userId }, process.env.JWT_REFRESH_SECRET, { expiresIn: kindOf(kind).ttl / 1000, jwtid: crypto.randomUUID() });

export const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict',
  path: '/api/v1/auth',
  maxAge: REFRESH_TTL_MS,
};

export const sessionExpiry = (kind) => new Date(Date.now() + kindOf(kind).ttl);
/** The refresh cookie of a login; without a max age the browser drops it when it closes. */
export const sessionCookie = (kind) => {
  const { maxAge: _maxAge, ...rest } = cookieOptions;
  return kindOf(kind).untilClosed ? rest : { ...rest, maxAge: kindOf(kind).ttl };
};

export const publicUser = (u) => {
  const base = {
    id: u._id,
    name: u.name,
    email: u.email,
    role: u.role,
  };
  if (u.role !== 'admin') return base;

  let adminRole = null;
  if (u.adminRole && typeof u.adminRole === 'object' && u.adminRole.name) {
    adminRole = {
      _id: u.adminRole._id,
      name: u.adminRole.name,
      slug: u.adminRole.slug,
      description: u.adminRole.description ?? '',
      isSystem: Boolean(u.adminRole.isSystem),
      permissions: normalizePermissions(u.adminRole.permissions),
    };
  } else if (u.adminRole) {
    adminRole = { _id: u.adminRole };
  }

  return { ...base, adminRole };
};

export const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
