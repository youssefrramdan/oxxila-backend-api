// src/routes/auth.routes.js
import { Router } from 'express';
import * as auth from '../controllers/auth.controller.js';
import { protectedRoutes } from '../middlewares/auth.middleware.js';
import { rateLimit } from '../middlewares/rateLimit.middleware.js';
import {
  changePasswordValidator,
  firstPasswordValidator,
  registerValidator,
  loginValidator,
  forgetPasswordValidator,
  resetPasswordValidator,
  verifyResetTokenValidator,
} from '../validators/auth.validator.js';

const router = Router();

/** 10 wrong passwords for one account from one address = a 15 minute break. */
const loginLimit = rateLimit({
  max: 10,
  windowMs: 15 * 60 * 1000,
  failuresOnly: true,
  key: (req) => `${req.ip}|${String(req.body?.email || '').trim().toLowerCase()}`,
});

router.post('/register', registerValidator, auth.register);
router.post('/login', loginLimit, loginValidator, auth.login);
router.post('/refresh', auth.refreshAccessToken);
router.post('/logout', auth.logout);
router.get('/me', protectedRoutes, auth.me);
router.post(
  '/change-password',
  protectedRoutes,
  rateLimit({ max: 10, windowMs: 15 * 60 * 1000, failuresOnly: true, key: (req) => String(req.user?._id) }),
  changePasswordValidator,
  auth.changePassword
);
router.post('/first-password', protectedRoutes, firstPasswordValidator, auth.setFirstPassword);

router.post('/forgot-password', forgetPasswordValidator, auth.forgetPassword);
router.get('/reset-password/:token', verifyResetTokenValidator, auth.verifyResetToken);
router.post('/reset-password/:token', resetPasswordValidator, auth.resetPassword);

// Google OAuth — no validators needed; Passport handles the handshake.
router.get('/google', auth.googleRedirect);
router.get('/google/callback', auth.googleCallback);

router.get('/facebook', auth.facebookRedirect);
router.get('/facebook/callback', auth.facebookCallback);

export default router;
