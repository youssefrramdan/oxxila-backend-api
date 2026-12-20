// src/jobs/partnerContent.job.js
import cron from 'node-cron';
import logger from '../config/logger.js';
import { runMetaSync, runUploadReminder } from '../services/partners/content/maintenance.js';

/**
 * Every 30 minutes: the Meta sync (only when its switches are on). Hourly check for the daily upload
 * reminder. `metaOnly`: SAFE_LOCAL with SAFE_LOCAL_META=1 runs only the Meta sync.
 */
export const startPartnerContentJob = ({ metaOnly = false } = {}) => {
  cron.schedule('*/30 * * * *', async () => {
    try {
      await runMetaSync();
    } catch (error) {
      logger.error('[PartnerContent] Meta sync failed', { error: error.message });
    }
  }, { timezone: 'Africa/Cairo' });
  if (metaOnly) return;
  cron.schedule('5 * * * *', async () => {
    try {
      await runUploadReminder();
    } catch (error) {
      logger.error('[PartnerContent] Upload reminder failed', { error: error.message });
    }
  }, { timezone: 'Africa/Cairo' });
};
