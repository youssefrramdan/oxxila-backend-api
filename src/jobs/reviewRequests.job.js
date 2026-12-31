// src/jobs/reviewRequests.job.js
import cron from 'node-cron';
import logger from '../config/logger.js';
import { sendNextReviewRequest } from '../services/reviewRequests.js';

/**
 * From 10:00 to 20:59 in Cairo, one email every 10 minutes at most: the host allows 5 emails a minute for everything
 * the shop sends. REVIEW_REQUEST_EMAILS=off stops them.
 */
export const startReviewRequestsJob = () => {
  let busy = false;
  cron.schedule('*/10 10-20 * * *', async () => {
    if (process.env.REVIEW_REQUEST_EMAILS === 'off' || busy) return;
    busy = true;
    try {
      await sendNextReviewRequest();
    } catch (error) {
      logger.error('[ReviewRequests] Failed', { error: error.message });
    } finally {
      busy = false;
    }
  }, { timezone: 'Africa/Cairo' });
};
