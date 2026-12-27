// src/services/partners/access.js
//
// How a partner gets into the dashboard: with their own store account. The link we email opens the
// onboarding and never signs anyone in, because people forward links.
import Coupon from '../../models/Coupon.js';
import PartnerApplication from '../../models/PartnerApplication.js';
import User from '../../models/User.js';
import ApiError from '../../utils/apiError.js';
import { cleanEmail, isPlaceholderEmail } from '../../utils/emailAddress.js';
import { clientBaseUrl, ensureReferralCoupon } from '../../utils/loyalty.js';
import { notifyPartner } from './notify.js';
import { baseRateFor, getPartnerSettings } from './program.js';

export const onboardingUrl = () => `${clientBaseUrl()}/partners/onboarding`;

export { isPlaceholderEmail };

/**
 * The store account of an email. Accounts made by the sign-up form are saved without Gmail dots,
 * accounts made by Google keep them, so both forms are looked up.
 */
export const findAccountByEmail = (email, emailKey) =>
  User.findOne({ email: { $in: [...new Set([email, emailKey].map((e) => String(e || '').toLowerCase()).filter(Boolean))] } });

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

/** Where a partner reads mail: the address set for them, else the one in their application, else the account's own. '' = none. */
export const contactEmail = async (user) => {
  if (user.partner?.contactEmail) return user.partner.contactEmail;
  const application = await PartnerApplication.findOne({ user: user._id, status: 'approved' }).sort({ createdAt: -1 }).select('email').lean();
  return cleanEmail(application?.email || (isPlaceholderEmail(user.email) ? '' : user.email));
};

/** Tell a partner their code and the way in: in the account always, and by email when there is an address. Resolves to whether an email is on its way. */
export const sendPartnerAccess = async (userId, { first = false } = {}) => {
  const user = await User.findById(userId);
  if (!user) return false;
  const [settings, coupon, to] = await Promise.all([getPartnerSettings(), ensureReferralCoupon(user), contactEmail(user)]);
  const sent = await notifyPartner(first ? 'accepted' : 'accessResent', {
    userId: user._id,
    to,
    params: { code: coupon.code },
    mail: {
      locale: user.partner?.locale || 'ar',
      name: user.name,
      /** Empty for an account that signs in with Facebook and has no address of its own. */
      accountEmail: isPlaceholderEmail(user.email) ? '' : user.email,
      code: coupon.code,
      discount: { type: coupon.discountType, value: coupon.discountValue },
      rate: baseRateFor(user, settings),
      url: onboardingUrl(),
    },
  });
  if (sent) await User.updateOne({ _id: user._id }, { $set: { 'partner.portalInvitedAt': new Date() } }, { timestamps: false });
  return sent;
};
