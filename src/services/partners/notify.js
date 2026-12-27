// src/services/partners/notify.js
//
// The only place that tells a partner something happened. One row per event says where it shows:
// in the bell, by email, or both. (The strip at the top of a page is worked out from the live state
// and is never stored.)
import logger from '../../config/logger.js';
import { queueEmail } from './mailQueue.js';
import PartnerNotification from '../../models/PartnerNotification.js';
import {
  addressNeededEmail,
  applicationReceivedEmail,
  applicationRejectedEmail,
  batchOpenEmail,
  campaignNewEmail,
  challengeCloseEmail,
  challengeWonEmail,
  commissionReadyEmail,
  contentChangesEmail,
  contentFoundEmail,
  contestWonEmail,
  deliveryReminderEmail,
  codeIssuedEmail,
  firstSaleEmail,
  giftSentEmail,
  idleEmail,
  inviteEmail,
  levelUpEmail,
  originalAskedEmail,
  termsUpdatedEmail,
  levelWarnEmail,
  partnerAcceptedEmail,
  partnerReactivatedEmail,
  partnerSuspendedEmail,
  problemAnsweredEmail,
  newSaleEmail,
  productShippedEmail,
  resultEmail,
  teamMessageEmail,
  welcomeEarnEmail,
  welcomeShareEmail,
  welcomeStartEmail,
  withdrawalRequestedEmail,
} from '../../utils/emailTemplates/partnerTemplates.js';

const EVENTS = {
  applicationReceived: { email: applicationReceivedEmail },
  applicationRejected: { email: applicationRejectedEmail },
  accepted: { bell: true, email: partnerAcceptedEmail },
  /** The code was changed. A new partner's code is in `accepted`. */
  codeIssued: { bell: true, email: codeIssuedEmail },
  /** Same email again ("it didn't arrive"), without a second line in the bell. */
  accessResent: { email: partnerAcceptedEmail },
  /** `optional`: the partner can switch this email off from their account (key in partner.emailPrefs). */
  levelUp: { bell: true, email: levelUpEmail, optional: 'challenges' },
  levelWarn: { bell: true, email: levelWarnEmail },
  /** A challenge was won. The email only goes out when `mail` is passed (not for daily ones) and can be switched off. */
  challengeWon: { bell: true, email: challengeWonEmail, emailOnRequest: true, optional: 'challenges' },
  levelDown: { bell: true },
  suspended: { bell: true, email: partnerSuspendedEmail },
  reactivated: { bell: true, email: partnerReactivatedEmail },
  withdrawalRequested: { bell: true, email: withdrawalRequestedEmail },
  // The emails of these three are in emails.js.
  withdrawalApproved: { bell: true },
  withdrawalPaid: { bell: true },
  withdrawalRejected: { bell: true },
  adjustment: { bell: true },
  // Phase 4. The four "opened / invited" emails can be switched off with emailPrefs.campaigns.
  campaignNew: { bell: true, email: campaignNewEmail, optional: 'campaigns' },
  /** Bell for everyone with the PR tab; the email only for those who asked to be reminded (`mail` passed). */
  batchOpen: { bell: true, email: batchOpenEmail, emailOnRequest: true },
  campaignInvite: { bell: true, email: inviteEmail, optional: 'campaigns' },
  batchInvite: { bell: true, email: inviteEmail, optional: 'campaigns' },
  campaignResult: { bell: true, email: (m) => resultEmail({ ...m, isBatch: false }) },
  batchResult: { bell: true, email: (m) => resultEmail({ ...m, isBatch: true }) },
  giftSent: { bell: true, email: giftSentEmail },
  addressNeeded: { bell: true, email: addressNeededEmail },
  productShipped: { bell: true, email: productShippedEmail },
  /** Money row only in the bell (the money email rule is the same as for challenges). */
  campaignPaid: { bell: true },
  // Phase 5: deliveries and content. Bell lines are written by the dashboard from the params.
  contentFound: { bell: true, email: contentFoundEmail },
  contentApproved: { bell: true },
  contentChanges: { bell: true, email: contentChangesEmail },
  contentRejected: { bell: true },
  /** The team wants the video as it left the phone. */
  originalAsked: { bell: true, email: originalAskedEmail },
  contestWon: { bell: true, email: contestWonEmail },
  /** The program terms changed (src/scripts/partnerTermsNotice.js). */
  termsUpdated: { bell: true, email: termsUpdatedEmail },
  deliveryReminder: { bell: true, email: deliveryReminderEmail },
  deliveryLate: { bell: true },
  extensionAdded: { bell: true },
  problemAnswered: { bell: true, email: problemAnsweredEmail },
  /** Meta is down: «ابعت اللينك لحد ما يرجع». */
  metaDown: { bell: true },
  // What the program sends on its own (automation.js). emailPrefs.tips switches off the welcome and the nudges.
  welcomeEarn: { bell: true, email: welcomeEarnEmail, optional: 'tips' },
  welcomeShare: { bell: true, email: welcomeShareEmail, optional: 'tips' },
  welcomeStart: { bell: true, email: welcomeStartEmail, optional: 'tips' },
  idle: { bell: true, email: idleEmail, optional: 'tips' },
  firstSale: { bell: true, email: firstSaleEmail },
  /** Every sale after the first, with its commission. */
  newSale: { bell: true, email: newSaleEmail },
  commissionReady: { bell: true, email: commissionReadyEmail },
  challengeClose: { bell: true, email: challengeCloseEmail, emailOnRequest: true, optional: 'challenges' },
  /** A message from the team. The email only goes out when `mail` is passed. */
  message: { bell: true, email: teamMessageEmail, emailOnRequest: true },
};

/**
 * Never throws. Resolves to whether the email is on its way (true when the event has no email). Whether it arrived is in PartnerEmail.
 * @param {keyof typeof EVENTS} type
 * @param {object} o
 * @param {string} [o.userId]  needed for bell events
 * @param {string} [o.to]      email address
 * @param {object} [o.params]  small, non-secret values the bell line needs
 * @param {object} [o.mail]    values for the email template
 * @param {object} [o.prefs]   the partner's emailPrefs, to honour switched-off optional emails
 * @param {boolean} [o.bellOnly] leave the email out this time
 * @param {object} [o.extra]   more bell fields: sentBy, batch
 */
export const notifyPartner = async (type, { userId, to, params = {}, mail = {}, prefs, bellOnly = false, extra = {} } = {}) => {
  const event = EVENTS[type];
  if (!event) throw new Error(`Unknown partner event: ${type}`);
  if (event.bell && userId) {
    await PartnerNotification.create({ partner: userId, type, params, ...extra }).catch((error) =>
      logger.error(`Partner notification "${type}" failed: ${error.message}`)
    );
  }
  if (!event.email || bellOnly) return true;
  if (event.optional && prefs?.[event.optional] === false) return true;
  if (event.emailOnRequest && !Object.keys(mail).length) return true;
  try {
    return await queueEmail({ partner: userId ?? null, type, batch: extra.batch ?? null, to, ...event.email(mail) });
  } catch (error) {
    logger.error(`Partner email "${type}" failed: ${error.message}`);
    return false;
  }
};
