// src/utils/partnerAccess.js
//
// How a partner gets into the dashboard. Someone with a store account keeps using it; someone
// without one gets an account and a temporary password that works for 3 days and must be replaced
// at the first login. The link never signs anyone in: people forward links.
import crypto from 'crypto';
import Coupon from '../models/Coupon.js';
import PartnerApplication from '../models/PartnerApplication.js';
import User from '../models/User.js';
import ApiError from './apiError.js';
import { clientBaseUrl, ensureReferralCoupon, onUserCreated } from './loyalty.js';
import { notifyPartner } from './notifyPartner.js';
import { baseRateFor, getPartnerSettings } from './partners.js';
import { uniquePhones } from './phoneNumber.js';

export const TEMP_PASSWORD_DAYS = 3;
const DAY = 24 * 60 * 60 * 1000;

// No 0/O, 1/l/I: people type it from a phone screen.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const pick = (n) => Array.from({ length: n }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
const temporaryPassword = () => `Ox-${pick(4)}-${pick(4)}`;

export const partnerLoginUrl = () => `${clientBaseUrl()}/partners/login`;

const isPlaceholderEmail = (email) => /@oauth\./i.test(String(email || ''));

/**
 * The store account of an email. Accounts made by the sign-up form are saved without Gmail dots,
 * accounts made by Google keep them, so both forms are looked up.
 */
export const findAccountByEmail = (email, emailKey) =>
  User.findOne({ email: { $in: [...new Set([email, emailKey].map((e) => String(e || '').toLowerCase()).filter(Boolean))] } });

/** New store account for an accepted partner. The password is set when the access email is sent. */
export const openPartnerAccount = async ({ name, emailKey, phone }) => {
  const user = new User({ name, email: emailKey, phone, phones: uniquePhones([phone]) });
  user.setTemporaryPassword(temporaryPassword(), new Date(Date.now() + TEMP_PASSWORD_DAYS * DAY));
  await user.save();
  await onUserCreated(user, { sendWelcome: false });
  return user;
};

/** Change a partner's code. Orders already placed keep the code they were placed with. */
export const setPartnerCode = async (user, value) => {
  const code = String(value || '').trim().toUpperCase();
  const coupon = await ensureReferralCoupon(user);
  if (!code || coupon.code === code) return coupon.code;
  if (!/^[A-Z0-9]{3,20}$/.test(code)) throw new ApiError('The code must be 3-20 English letters or numbers', 400, { code: 'CODE_FORMAT' });
  if (await Coupon.exists({ code, _id: { $ne: coupon._id } })) throw new ApiError('This code is already taken', 409, { code: 'CODE_TAKEN' });
  await Coupon.updateOne({ _id: coupon._id }, { $set: { code } });
  await User.updateOne({ _id: user._id }, { $set: { referralCode: code } });
  return code;
};

/** The address the partner wrote in their application, else the account's own. */
export const contactEmail = async (user) => {
  const application = await PartnerApplication.findOne({ user: user._id, status: 'approved' }).sort({ createdAt: -1 }).select('email').lean();
  return application?.email || (isPlaceholderEmail(user.email) ? '' : user.email);
};

/**
 * Email a partner how to get in. An account still on its temporary password gets a fresh one
 * (the old one cannot be read back). Resolves to whether the email was sent.
 */
export const sendPartnerAccess = async (userId, { first = false } = {}) => {
  const user = await User.findById(userId).select('+password');
  if (!user) return false;
  const [settings, coupon, to] = await Promise.all([getPartnerSettings(), ensureReferralCoupon(user), contactEmail(user)]);
  if (!to) return false;

  let password;
  if (user.mustChangePassword) {
    password = temporaryPassword();
    user.setTemporaryPassword(password, new Date(Date.now() + TEMP_PASSWORD_DAYS * DAY));
    await user.save();
  }
  const signIn = password ? 'temporary' : user.password ? 'store' : 'social';
  const sent = await notifyPartner(first ? 'accepted' : 'accessResent', {
    userId: user._id,
    to,
    params: { code: coupon.code },
    mail: {
      locale: user.partner?.locale || 'ar',
      name: user.name,
      email: signIn === 'temporary' || isPlaceholderEmail(user.email) ? to : user.email,
      code: coupon.code,
      discount: { type: coupon.discountType, value: coupon.discountValue },
      rate: baseRateFor(user, settings),
      signIn,
      password,
      days: TEMP_PASSWORD_DAYS,
      loginUrl: partnerLoginUrl(),
    },
  });
  if (sent) await User.updateOne({ _id: user._id }, { $set: { 'partner.portalInvitedAt': new Date() } }, { timestamps: false });
  return sent;
};
