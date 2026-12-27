// src/models/PartnerEmail.js
//
// One email to one partner, from the moment it is asked for until the partner's mail provider takes it or refuses it.
// Written and moved only by services/partners/mailQueue.js.
import mongoose from 'mongoose';

/**
 * queued: waiting its turn. sending: being handed over. sent: our mail server has it, the provider has not answered yet.
 * delivered: the provider took it. failed: it will not arrive, `code` says why.
 */
export const EMAIL_STATUSES = ['queued', 'sending', 'sent', 'delivered', 'failed'];

const partnerEmailSchema = new mongoose.Schema(
  {
    /** null = a note to the team. */
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    type: { type: String, required: true, trim: true, maxlength: 40 },
    /** The group message it belongs to (PartnerNotification.batch). */
    batch: { type: String, default: null },
    to: { type: String, trim: true, maxlength: 254, default: '' },
    subject: { type: String, default: '' },
    html: { type: String, default: '' },
    text: { type: String, default: '' },
    status: { type: String, enum: EMAIL_STATUSES, default: 'queued' },
    /** Why it failed or waits: see mailLog.js. `detail` is the server's own answer. */
    code: { type: String, default: null },
    detail: { type: String, maxlength: 500, default: '' },
    /** Lower goes first: what one partner waits for, before what everybody gets. */
    priority: { type: Number, default: 0 },
    attempts: { type: Number, default: 0 },
    /** Times the team sent it again after it failed. */
    resends: { type: Number, default: 0 },
    nextAt: { type: Date, default: Date.now },
    claimedAt: { type: Date, default: null },
    sentAt: { type: Date, default: null },
    /** When it was delivered or given up. */
    doneAt: { type: Date, default: null },
    /** Its number in our mail server's queue and log. */
    queueId: { type: String, default: null },
    messageId: { type: String, default: null },
  },
  { timestamps: true }
);

partnerEmailSchema.index({ status: 1, priority: 1, nextAt: 1 });
partnerEmailSchema.index({ batch: 1, status: 1 });
partnerEmailSchema.index({ partner: 1, createdAt: -1 });
partnerEmailSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 24 * 60 * 60 });

const PartnerEmail = mongoose.model('PartnerEmail', partnerEmailSchema);
export default PartnerEmail;
