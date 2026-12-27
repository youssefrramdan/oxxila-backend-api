// src/jobs/partnerEmails.job.js
import cron from 'node-cron';
import logger from '../config/logger.js';
import { drain, trackDeliveries } from '../services/partners/mailQueue.js';

/** Every minute: read what the mail server did with the emails it took, then send what is due. */
export const startPartnerEmailsJob = () => {
  let busy = false;
  cron.schedule('* * * * *', async () => {
    if (busy) return;
    busy = true;
    try {
      await trackDeliveries();
    } catch (error) {
      logger.error('[PartnerEmails] Failed', { error: error.message });
    } finally {
      busy = false;
    }
    void drain();
  });
};
