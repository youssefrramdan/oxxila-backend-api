// src/jobs/partnerMaintenance.job.js
import cron from 'node-cron';
import logger from '../config/logger.js';
import { openScheduledCampaigns } from '../services/partners/campaigns/index.js';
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

  // Every 5 minutes: a scheduled campaign opens close to its time.
  cron.schedule('*/5 * * * *', async () => {
    try {
      await openScheduledCampaigns();
    } catch (error) {
      logger.error('[ScheduledCampaigns] Failed', { error: error.message });
    }
  }, { timezone: 'Africa/Cairo' });
};
