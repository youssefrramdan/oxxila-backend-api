// src/services/partners/campaigns/opening.js — opening a campaign or batch and telling partners.
import logger from '../../../config/logger.js';
import User from '../../../models/User.js';
import ApiError from '../../../utils/apiError.js';
import { assertPrStock } from '../../../utils/prOrders.js';
import { getPartnerSettings } from '../program.js';
import { pickLang } from '../shared.js';
import { effectiveTabs } from '../view.js';
import { inAudience, loadProducts, productName, tell } from './basics.js';

// ── Opening ──

/** What must be filled before a campaign goes live. Throws 400 INCOMPLETE with the missing fields. */
export const assertReadyToOpen = (c) => {
  const missing = [];
  if (c.kind === 'content' && !c.content?.types?.length) missing.push('content.types');
  if (c.kind === 'sales' && !(c.sales?.target > 0 && c.sales?.days > 0)) missing.push('sales');
  if (c.kind === 'boost') {
    if (!c.boost?.products?.length) missing.push('boost.products');
    if (!(c.boost?.extraRate >= 1)) missing.push('boost.extraRate');
    if (!c.startsAt) missing.push('startsAt');
    if (!c.endsAt) missing.push('endsAt');
  } else {
    if (!c.places) missing.push('places');
    if (c.kind === 'content' && !c.applyUntil) missing.push('applyUntil');
  }
  if (c.startsAt && c.endsAt && +new Date(c.endsAt) <= +new Date(c.startsAt)) missing.push('endsAt');
  if (missing.length) throw new ApiError('Fill the missing fields first', 400, { code: 'INCOMPLETE', details: missing });
};

/** Can the store cover the campaign's bundle × places? What it already holds or sent counts. */
export const assertBundleStock = (c) =>
  assertPrStock(
    (c.reward?.bundle ?? []).map((b) => ({ product: b.product, qty: b.qty * (c.places || 0) })),
    { exclude: { kind: 'campaign', ref: c._id } }
  );

/** The campaign just opened: tell the partners it is for. Never throws. */
export const notifyOpened = async (campaign) => {
  try {
    const settings = await getPartnerSettings();
    const products = await loadProducts(campaign.reward?.bundle?.map((b) => b.product) ?? []);
    const partners = await User.find({ 'partner.isPartner': true }).select('name email partner').lean();
    for (const u of partners) {
      if (!inAudience(campaign, u, settings) || !effectiveTabs(u, settings).campaigns) continue;
      const remind = Boolean(u.partner?.remind?.campaigns);
      if (!remind && u.partner?.emailPrefs?.campaigns === false) continue;
      await tell(u._id, 'campaignNew', {
        ignorePrefs: remind,
        params: { campaignId: String(campaign._id), kind: campaign.kind, titleAr: campaign.titleAr, titleEn: campaign.titleEn },
        mail: (l) => ({
          title: pickLang(l, campaign.titleAr, campaign.titleEn),
          cash: campaign.reward?.cash ?? 0,
          bundle: (campaign.reward?.bundle ?? []).map((b) => productName(products.get(String(b.product)), l)),
          until: campaign.applyUntil ?? null,
          boost: campaign.kind === 'boost' ? campaign.boost.extraRate : null,
        }),
      });
      if (remind) await User.updateOne({ _id: u._id }, { $set: { 'partner.remind.campaigns': null } }, { timestamps: false });
    }
  } catch (error) {
    logger.error(`Campaign opened notice failed: ${error.message}`);
  }
};

/** A PR batch just opened: bell for everyone with the PR tab, email for those who asked to be reminded. */
export const notifyBatchOpened = async (batch) => {
  try {
    const settings = await getPartnerSettings();
    const partners = await User.find({ 'partner.isPartner': true }).select('name email partner').lean();
    for (const u of partners) {
      if (!effectiveTabs(u, settings).pr) continue;
      const remind = Boolean(u.partner?.remind?.batch);
      await tell(u._id, 'batchOpen', {
        params: { batchId: String(batch._id), number: batch.number, titleAr: batch.titleAr, titleEn: batch.titleEn },
        mail: remind ? (l) => ({ title: pickLang(l, batch.titleAr, batch.titleEn), until: batch.closesAt ?? null }) : null,
      });
      if (remind) await User.updateOne({ _id: u._id }, { $set: { 'partner.remind.batch': null } }, { timestamps: false });
    }
  } catch (error) {
    logger.error(`Batch opened notice failed: ${error.message}`);
  }
};
