// src/services/partners/content/counts.js
//
// Numbers for the admin: overview block and navigation badges.
import CampaignEntry from '../../../models/CampaignEntry.js';
import LoyaltySettings from '../../../models/LoyaltySettings.js';
import PartnerContent from '../../../models/PartnerContent.js';
import PrRequest from '../../../models/PrRequest.js';
import { realPartners } from '../demo.js';
import { KEPT_UNOWNED, LOOSE, TO_REVIEW } from './content.js';

/** { review, loose (of partners), unowned (nobody's, not kept yet), uploads, problems, late } */
export const contentCounts = async () => {
  const real = await realPartners();
  const [review, loose, unowned, uploads, pe, pr, lateE, lateR] = await Promise.all([
    PartnerContent.countDocuments({ ...real, ...TO_REVIEW }),
    PartnerContent.countDocuments({ $and: [real, LOOSE, { status: 'in_review' }] }),
    PartnerContent.countDocuments({ $and: [real, LOOSE, { status: 'owner_unknown' }], $nor: [KEPT_UNOWNED] }),
    PartnerContent.countDocuments({ ...real, 'file.state': 'task' }),
    CampaignEntry.countDocuments({ ...real, 'delivery.problem.state': 'open' }),
    PrRequest.countDocuments({ ...real, 'delivery.problem.state': 'open' }),
    CampaignEntry.countDocuments({ ...real, 'delivery.state': 'late' }),
    PrRequest.countDocuments({ ...real, 'delivery.state': 'late' }),
  ]);
  return { review, loose, unowned, uploads, problems: pe + pr, late: lateE + lateR };
};

/** Overview block: { review, uploads, problems, metaDown, metaError }. */
export const overviewContent = async () => {
  const [c, settings] = await Promise.all([contentCounts(), LoyaltySettings.getSingleton()]);
  const meta = settings.partnersHub?.content?.meta;
  const down = Boolean(meta?.enabled) && meta?.health?.ok === false;
  return { review: c.review, uploads: c.uploads, problems: c.problems, metaDown: down, metaError: down ? meta.health.lastError || null : null };
};

/** Nav badges: { review, loose, unowned, deliveries (problems + late), uploads }. */
export const contentBadges = async () => {
  const c = await contentCounts();
  return { review: c.review, loose: c.loose, unowned: c.unowned, deliveries: c.problems + c.late, uploads: c.uploads };
};
