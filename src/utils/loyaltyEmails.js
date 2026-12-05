// src/utils/loyaltyEmails.js
import logger from '../config/logger.js';
import sendEmail from './email.js';
import welcomeReferralTemplate from './emailTemplates/welcomeReferralTemplate.js';
import { clientBaseUrl, inviteLink } from './loyalty.js';

/** Template props for a customer's invite email. */
export const buildReferralEmailProps = ({ user, coupon, settings, locale = 'ar', variant = 'welcome' }) => ({
  locale,
  variant,
  name: user.name,
  code: coupon.code,
  discountType: coupon.discountType,
  discountValue: coupon.discountValue,
  minOrderAmount: coupon.minOrderAmount ?? 0,
  signupBonusPoints: settings.signupBonusPoints,
  firstOrderPoints: settings.firstOrderPoints,
  repeatCustomerPoints: settings.repeatCustomerPoints,
  ownPurchasePoints: settings.ownPurchasePoints,
  inviteUrl: inviteLink(coupon.code),
  rewardsUrl: `${clientBaseUrl()}/account/rewards`,
  shopUrl: `${clientBaseUrl()}/shop`,
});

/** Fire-and-forget friendly: logs instead of throwing so signup never fails on SMTP. */
export const sendReferralWelcomeEmail = async (args) => {
  try {
    const { subject, html, text } = welcomeReferralTemplate(buildReferralEmailProps(args));
    await sendEmail({ email: args.user.email, subject, html, text });
    return true;
  } catch (error) {
    logger.error(`Referral email failed for ${args.user?._id}: ${error.message}`);
    return false;
  }
};
