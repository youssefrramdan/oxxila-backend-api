// src/jobs/partnerMaintenance.job.js
import cron from 'node-cron';
import logger from '../config/logger.js';
import { runPartnerMaintenance } from '../services/partners/program.js';

/** Hourly: commissions past the returns window become withdrawable; challenges are recounted. */
export const startPartnerMaintenanceJob = () => {
  cron.schedule('7 * * * *', async () => {
    try {
      await runPartnerMaintenance();
    } catch (error) {
      logger.error('[PartnerMaintenance] Failed', { error: error.message });
    }
  }, { timezone: 'Africa/Cairo' });
};
