// src/middlewares/auth.middleware.js
import jwt from 'jsonwebtoken';
import asyncHandler from 'express-async-handler';
import ApiError from '../utils/apiError.js';
import User from '../models/User.js';
import logger from '../config/logger.js';

const ACTIVITY_WRITE_EVERY_MS = 5 * 60 * 1000;

/** Customers' "last active" for the admin filters; written at most every 5 minutes, never awaited. */
const touchActivity = (user) => {
  if (user?.role !== 'user') return;
  const last = user.lastActiveAt ? new Date(user.lastActiveAt).getTime() : 0;
  if (Date.now() - last < ACTIVITY_WRITE_EVERY_MS) return;
  User.updateOne({ _id: user._id }, { $set: { lastActiveAt: new Date() } }).catch((err) =>
    logger.error(`lastActiveAt update failed for ${user._id}: ${err.message}`)
  );
};

/**
 * @desc    Protect routes — verify the Bearer token and attach the user to req.
 */
export const protectedRoutes = asyncHandler(async (req, res, next) => {
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.split(' ')[1]
    : null;

  if (!token) {
    return next(new ApiError('You are not logged in. Please log in to access this resource.', 401));
  }

  const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);

  const user = await User.findById(decoded.userId).populate({
    path: 'adminRole',
    select: 'name slug description isSystem permissions',
  });
  if (!user) return next(new ApiError('The account linked to this token no longer exists', 401));
  if (!user.active) return next(new ApiError('This account has been deactivated', 403));
  if (user.changedPasswordAfter?.(decoded.iat)) {
    return next(new ApiError('Password was recently changed. Please log in again.', 401));
  }

  req.user = user;
  touchActivity(user);
  next();
});

/**
 * @desc    If a valid access token is present, attach `req.user` (same rules as protectedRoutes).
 *          Missing or invalid tokens continue without authentication.
 */
export const optionalAuth = asyncHandler(async (req, res, next) => {
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.split(' ')[1]
    : null;

  if (!token) return next();

  try {
    const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
    const user = await User.findById(decoded.userId);
    if (user?.active && !user.changedPasswordAfter?.(decoded.iat)) {
      req.user = user;
      touchActivity(user);
    }
  } catch {
    // Anonymous access
  }

  next();
});

/**
 * @desc    Allow only users whose role is in `roles`.
 */
export const allowTo = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return next(new ApiError('You do not have permission to perform this action', 403));
  }
  next();
};
