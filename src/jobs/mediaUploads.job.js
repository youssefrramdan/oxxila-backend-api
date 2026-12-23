// src/jobs/mediaUploads.job.js
import cron from 'node-cron';
import logger from '../config/logger.js';
import { clearAbandonedUploads } from '../services/mediaLibrary.js';

/** Nightly: remove uploads to the media library that nobody came back to finish. */
export const startMediaUploadsJob = () => {
  cron.schedule('40 3 * * *', async () => {
    try {
      const cleared = await clearAbandonedUploads();
      if (cleared) logger.info(`[MediaUploads] Cleared ${cleared} unfinished uploads`);
    } catch (error) {
      logger.error('[MediaUploads] Failed', { error: error.message });
    }
  }, { timezone: 'Africa/Cairo' });
};
