// src/controllers/auth.controller.js
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import asyncHandler from 'express-async-handler';
import passport from 'passport';
import User from '../models/User.js';
import { onUserCreated } from '../utils/loyalty.js';
import RefreshToken from '../models/RefreshToken.js';
import ApiError from '../utils/apiError.js';
import sendResponse from '../utils/apiResponse.js';
import sendEmail from '../utils/email.js';
import resetPasswordTemplate from '../utils/emailTemplates/resetPasswordTemplate.js';
import { accountOfMailbox } from '../utils/mailboxAccount.js';
import { cleanEmail } from '../utils/emailAddress.js';
import { uniquePhones } from '../utils/phoneNumber.js';
import {
  RESET_TOKEN_TTL_MIN,
  generateAccessToken,
  generateRefreshToken,
  cookieOptions,
  sessionCookie,
  sessionExpiry,
  sessionKind,
  publicUser,
  sha256,
} from '../utils/auth/tokens.js';
import {
  facebookOAuthEnabled,
  redirectFacebookNotConfigured,
  issueOAuthTokensAndRedirect,
} from '../utils/auth/oauth.js';

/**
 * @desc    Register a new user
 * @route   POST /api/v1/auth/register
 * @access  Public
 */
export const register = asyncHandler(async (req, res, next) => {
  // Gmail reads a.b@ and ab@ as one mailbox: two accounts on it get each other's mail.
  if (await accountOfMailbox(req.body.email)) {
    return next(new ApiError('Email already in use', 409));
  }
  // Whitelist: never let a public signup set role, points, referral fields, etc.
  const { name, email, password, phone, ref, locale } = req.body;
  const user = await User.create({ name, email, password, phone, phones: uniquePhones([phone]) });
  // Invite code + signup bonus + welcome email (never fails the signup).
  await onUserCreated(user, { referralCode: ref, locale: locale === 'en' ? 'en' : 'ar' });
  sendResponse(res, {
    statusCode: 201,
    message: 'Registered successfully',
    data: { user: publicUser(user) },
  });
});

/** Start a session: refresh cookie + access token. */
const startSession = async (res, user, kind) => {
  const refreshToken = generateRefreshToken(user._id, kind);
  await RefreshToken.create({ token: refreshToken, userId: user._id, kind, expiresAt: sessionExpiry(kind) });
  res.cookie('refreshToken', refreshToken, sessionCookie(kind));
  return { accessToken: generateAccessToken(user._id), user: publicUser(user) };
};

/**
 * @desc    Log in with email and password
 * @route   POST /api/v1/auth/login
 * @access  Public
 */
export const login = asyncHandler(async (req, res, next) => {
  const user = await User.findOne({ email: { $in: [...new Set([req.body.email, cleanEmail(req.body.email)])] } })
    .select('+password')
    .populate({ path: 'adminRole', select: 'name slug description isSystem permissions' });
  if (!user || !(await user.comparePassword(req.body.password))) {
    return next(new ApiError('Incorrect email or password', 401));
  }
  if (!user.active) {
    return next(new ApiError('Your account has been deactivated', 403));
  }

  const kind = sessionKind({ role: user.role, remember: req.body.remember === true });
  sendResponse(res, { message: 'Logged in successfully', data: await startSession(res, user, kind) });
});

/**
 * @desc    Change the password of the signed-in account (needs the current one)
 * @route   POST /api/v1/auth/change-password
 * @access  Private
 */
export const changePassword = asyncHandler(async (req, res, next) => {
  const user = await User.findById(req.user._id).select('+password');
  if (!user.password) return next(new ApiError('This account signs in with Google or Facebook', 400, { code: 'NO_PASSWORD' }));
  if (!(await user.comparePassword(req.body.currentPassword))) {
    return next(new ApiError('The current password is wrong', 400, { code: 'WRONG_PASSWORD' }));
  }
  if (await user.comparePassword(req.body.newPassword)) {
    return next(new ApiError('Choose a password other than the current one', 400, { code: 'SAME_PASSWORD' }));
  }
  user.password = req.body.newPassword;
  await user.save();
  // Older sessions stop working; this one continues with a fresh token.
  const current = req.cookies?.refreshToken ? await RefreshToken.findOne({ token: req.cookies.refreshToken, userId: user._id }).lean() : null;
  await RefreshToken.deleteMany({ userId: user._id });
  const kind = current?.kind ?? sessionKind({ role: user.role });
  sendResponse(res, { message: 'Password changed', data: await startSession(res, user, kind) });
});

/**
 * @desc    Rotate refresh token and issue a new access token
 * @route   POST /api/v1/auth/refresh
 * @access  Public
 */
export const refreshAccessToken = asyncHandler(async (req, res, next) => {
  const token = req.cookies?.refreshToken;
  if (!token) return next(new ApiError('No refresh token', 401));

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_REFRESH_SECRET);
  } catch {
    res.clearCookie('refreshToken', cookieOptions);
    return next(new ApiError('Invalid or expired refresh token', 403));
  }

  const stored = await RefreshToken.findOneAndDelete({ token });
  if (!stored) {
    res.clearCookie('refreshToken', cookieOptions);
    return next(new ApiError('Invalid refresh token', 403));
  }

  const accessToken = generateAccessToken(decoded.userId);
  const kind = stored.kind ?? 'standard';
  const newRefreshToken = generateRefreshToken(decoded.userId, kind);

  await RefreshToken.create({
    token: newRefreshToken,
    userId: decoded.userId,
    kind,
    expiresAt: sessionExpiry(kind),
  });

  res.cookie('refreshToken', newRefreshToken, sessionCookie(kind));
  sendResponse(res, { message: 'Token refreshed', data: { accessToken } });
});

/**
 * @desc    Log out and clear the refresh-token cookie
 * @route   POST /api/v1/auth/logout
 * @access  Public
 */
export const logout = asyncHandler(async (req, res) => {
  const token = req.cookies?.refreshToken;
  if (token) await RefreshToken.deleteOne({ token });
  res.clearCookie('refreshToken', cookieOptions);
  sendResponse(res, { message: 'Logged out successfully' });
});

/**
 * @desc    Get the authenticated user
 * @route   GET /api/v1/auth/me
 * @access  Private
 */
export const me = asyncHandler(async (req, res) => {
  sendResponse(res, { data: publicUser(req.user) });
});

/**
 * @desc    Send a password-reset email if the account exists
 * @route   POST /api/v1/auth/forgot-password
 * @access  Public
 */
export const forgetPassword = asyncHandler(async (req, res) => {
  const genericResponse = {
    message: `If an account exists for this email, a reset link has been sent. The link will expire in ${RESET_TOKEN_TTL_MIN} minutes.`,
  };

  const user = await User.findOne({ email: req.body.email });
  if (!user) return sendResponse(res, genericResponse);

  const plainToken = crypto.randomBytes(32).toString('hex');
  user.passwordResetToken = sha256(plainToken);
  user.passwordResetExpires = Date.now() + RESET_TOKEN_TTL_MIN * 60 * 1000;
  await user.save({ validateBeforeSave: false });

  const base = (process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/$/, '');
  const resetUrl = `${base}/reset-password/${plainToken}`;

  try {
    await sendEmail({
      email: user.email,
      subject: 'Reset your Oxxila password',
      html: resetPasswordTemplate(resetUrl, { name: user.name, expiresInMinutes: RESET_TOKEN_TTL_MIN }),
    });
  } catch {
    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    await user.save({ validateBeforeSave: false });
  }

  sendResponse(res, genericResponse);
});

/**
 * @desc    Verify a password-reset token is still valid
 * @route   GET /api/v1/auth/reset-password/:token
 * @access  Public
 */
export const verifyResetToken = asyncHandler(async (req, res, next) => {
  const user = await User.findOne({
    passwordResetToken: sha256(req.params.token),
    passwordResetExpires: { $gt: Date.now() },
  });

  if (!user) return next(new ApiError('Reset link is invalid or has expired', 400));

  sendResponse(res, { message: 'Reset token is valid' });
});

/**
 * @desc    Reset password with a valid reset token
 * @route   POST /api/v1/auth/reset-password/:token
 * @access  Public
 */
export const resetPassword = asyncHandler(async (req, res, next) => {
  const { newPassword, confirmPassword } = req.body;
  if (newPassword !== confirmPassword) {
    return next(new ApiError('Passwords do not match', 400));
  }

  const user = await User.findOne({
    passwordResetToken: sha256(req.params.token),
    passwordResetExpires: { $gt: Date.now() },
  }).select('+passwordResetToken +passwordResetExpires');

  if (!user) return next(new ApiError('Reset link is invalid or has expired', 400));

  user.password = newPassword;
  user.passwordResetToken = undefined;
  user.passwordResetExpires = undefined;
  await user.save();

  await RefreshToken.deleteMany({ userId: user._id });

  sendResponse(res, { message: 'Your password has been reset successfully' });
});

/**
 * @desc    Start Google OAuth
 * @route   GET /api/v1/auth/google
 * @access  Public
 */
export const googleRedirect = passport.authenticate('google', {
  session: false,
  scope: ['profile', 'email'],
  prompt: 'select_account',
});

/**
 * @desc    Google OAuth callback — issue tokens and redirect
 * @route   GET /api/v1/auth/google/callback
 * @access  Public
 */
export const googleCallback = [
  passport.authenticate('google', {
    session: false,
    failureRedirect:
      process.env.OAUTH_FAILURE_REDIRECT || 'http://localhost:4200/login?error=google_failed',
  }),
  issueOAuthTokensAndRedirect,
];

/**
 * @desc    Start Facebook OAuth
 * @route   GET /api/v1/auth/facebook
 * @access  Public
 */
export const facebookRedirect = (req, res, next) => {
  if (!facebookOAuthEnabled) {
    return redirectFacebookNotConfigured(res);
  }
  return passport.authenticate('facebook', {
    session: false,
    scope: ['public_profile'],
  })(req, res, next);
};

/**
 * @desc    Facebook OAuth callback — issue tokens and redirect
 * @route   GET /api/v1/auth/facebook/callback
 * @access  Public
 */
export const facebookCallback = [
  (req, res, next) => {
    if (!facebookOAuthEnabled) {
      return redirectFacebookNotConfigured(res);
    }
    next();
  },
  passport.authenticate('facebook', {
    session: false,
    failureRedirect:
      process.env.FACEBOOK_OAUTH_FAILURE_REDIRECT ||
      'http://localhost:4200/login?error=facebook_failed',
  }),
  issueOAuthTokensAndRedirect,
];
