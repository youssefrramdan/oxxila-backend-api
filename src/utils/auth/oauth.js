// src/utils/auth/oauth.js
import asyncHandler from 'express-async-handler';
import RefreshToken from '../../models/RefreshToken.js';
import { facebookOAuthEnabled } from '../../config/passport.js';
import {
  generateAccessToken,
  generateRefreshToken,
  sessionCookie,
  sessionExpiry,
  sessionKind,
} from './tokens.js';

export const redirectFacebookNotConfigured = (res) => {
  const raw =
    process.env.OAUTH_FAILURE_REDIRECT || 'http://localhost:4200/login?error=google_failed';
  try {
    const u = new URL(raw);
    u.searchParams.set('error', 'facebook_not_configured');
    return res.redirect(u.toString());
  } catch {
    return res.redirect('http://localhost:4200/login?error=facebook_not_configured');
  }
};

export const issueOAuthTokensAndRedirect = asyncHandler(async (req, res) => {
  const accessToken = generateAccessToken(req.user._id);
  const kind = sessionKind({ role: req.user.role });
  const refreshToken = generateRefreshToken(req.user._id, kind);

  await RefreshToken.create({
    token: refreshToken,
    userId: req.user._id,
    kind,
    expiresAt: sessionExpiry(kind),
  });

  res.cookie('refreshToken', refreshToken, sessionCookie(kind));

  const successUrl = process.env.OAUTH_SUCCESS_REDIRECT || 'http://localhost:4200/oauth/success';
  res.redirect(`${successUrl}#accessToken=${accessToken}`);
});

export { facebookOAuthEnabled };
