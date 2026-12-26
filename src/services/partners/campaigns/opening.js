// src/services/partners/campaigns/opening.js — opening a campaign or batch and telling partners.
import logger from '../../../config/logger.js';
import PartnerCampaign from '../../../models/PartnerCampaign.js';
import User from '../../../models/User.js';
import ApiError from '../../../utils/apiError.js';
import { assertPrStock, holdPrStock } from '../../../utils/prOrders.js';
import { assertCampaignBudget, choosing } from '../budget.js';
import { getPartnerSettings } from '../program.js';
import { pickLang } from '../shared.js';
import { effectiveTabs } from '../view.js';
import { inAudience, loadProducts, productName, tell } from './basics.js';

// ── Opening ──

/** Why a scheduled campaign stayed closed, for the team's email. */
const WHY = { PR_STOCK_SHORT: 'المخزن مابقاش يكفي المنتجات', OVER_BUDGET: 'الميزانية مابقتش تكفي كل الأماكن', INCOMPLETE: 'فيه بيانات ناقصة' };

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
    if (c.openAt && c.applyUntil && +new Date(c.openAt) >= +new Date(c.applyUntil)) missing.push('openAt');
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

/** Everything a campaign needs before it is approved: its fields, a budget that covers it, and stock. */
export const assertCanOpen = async (c) => {
  assertReadyToOpen(c);
  assertCampaignBudget(c);
  if (c.kind !== 'boost') await assertBundleStock(c);
};

/** Approved for later: it waits for `openAt`. */
export const opensLater = (c, now = new Date()) => c.kind !== 'boost' && Boolean(c.openAt) && +new Date(c.openAt) > +now;

/** Opens an approved campaign (a boost starts running): checks it, holds the PR stock, then tells the partners. */
export const goLive = async (c, approval) => {
  await assertCanOpen(c);
  const { status: before, approval: old } = c;
  c.approval = approval;
  c.status = c.kind === 'boost' ? 'running' : 'open';
  c.openedAt = new Date();
  await c.save();
  await holdPrStock((c.reward?.bundle ?? []).map((b) => b.product), async () => {
    c.status = before;
    c.approval = old;
    c.openedAt = null;
    await c.save();
  });
  void notifyOpened(c.toObject());
};

/**
 * Opens the campaigns whose time has come. One that cannot open any more (its products sold out, say)
 * goes back to a draft and the team is told why; any other failure is tried again on the next run.
 */
export const openScheduledCampaigns = async (now = new Date()) => {
  const due = await PartnerCampaign.find({ status: 'scheduled', openAt: { $lte: now } }).select('_id').lean();
  for (const { _id } of due) {
    try {
      await choosing(_id, async () => {
        const c = await PartnerCampaign.findOne({ _id, status: 'scheduled' });
        if (!c || opensLater(c, now)) return;
        try {
          await goLive(c, c.approval);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          await PartnerCampaign.updateOne({ _id, status: 'scheduled' }, { $set: { status: 'draft', approval: null } });
          const { notifyTeam } = await import('../content/content.js');
          await notifyTeam(`حملة ماتفتحتش في ميعادها: ${c.titleAr}`, [`حملة «${c.titleAr}» كان ميعادها دلوقتي وماقدرتش تتفتح: ${WHY[error.code] ?? error.message}.`, 'رجعت مسودة. ظبّطها وافتحها تاني.'], { path: `/partners/campaigns/${_id}`, permission: 'partnerPayouts' });
        }
      });
    } catch (error) {
      logger.error(`Scheduled campaign ${_id} did not open: ${error.message}`);
    }
  }
};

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
