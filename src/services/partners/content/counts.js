// src/services/partners/content/counts.js
//
// Numbers for the admin: overview block and navigation badges.
import CampaignEntry from '../../../models/CampaignEntry.js';
import LoyaltySettings from '../../../models/LoyaltySettings.js';
import PartnerContent from '../../../models/PartnerContent.js';
import PrRequest from '../../../models/PrRequest.js';

/** { review, uploads, problems, late } */
export const contentCounts = async () => {
  const [review, uploads, pe, pr, lateE, lateR] = await Promise.all([
    PartnerContent.countDocuments({ status: { $in: ['in_review', 'owner_unknown'] } }),
    PartnerContent.countDocuments({ 'file.state': 'task' }),
    CampaignEntry.countDocuments({ 'delivery.problem.state': 'open' }),
    PrRequest.countDocuments({ 'delivery.problem.state': 'open' }),
    CampaignEntry.countDocuments({ 'delivery.state': 'late' }),
    PrRequest.countDocuments({ 'delivery.state': 'late' }),
  ]);
  return { review, uploads, problems: pe + pr, late: lateE + lateR };
};

/** Overview block: { review, uploads, problems, metaDown, metaError }. */
export const overviewContent = async () => {
  const [c, settings] = await Promise.all([contentCounts(), LoyaltySettings.getSingleton()]);
  const meta = settings.partnersHub?.content?.meta;
  const down = Boolean(meta?.enabled) && meta?.health?.ok === false;
  return { review: c.review, uploads: c.uploads, problems: c.problems, metaDown: down, metaError: down ? meta.health.lastError || null : null };
};

/** Nav badges: { review, deliveries (problems + late), uploads }. */
export const contentBadges = async () => {
  const c = await contentCounts();
  return { review: c.review, deliveries: c.problems + c.late, uploads: c.uploads };
};
