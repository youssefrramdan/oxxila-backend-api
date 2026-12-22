// src/models/CampaignEntry.js
//
// One partner inside one campaign: an application, an invitation or both. Unique per partner and campaign.
import mongoose from 'mongoose';
import deliverySchema from './deliverySchema.js';

export const ENTRY_STATUSES = ['invited', 'applied', 'accepted', 'declined', 'withdrawn', 'invite_declined', 'expired', 'cancelled', 'done'];

const { Schema } = mongoose;

const entrySchema = new Schema(
  {
    campaign: { type: Schema.Types.ObjectId, ref: 'PartnerCampaign', required: true, index: true },
    partner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    source: { type: String, enum: ['applied', 'invited'], default: 'applied' },
    status: { type: String, enum: ENTRY_STATUSES, required: true },
    /** The team's draft choice. The partner sees nothing until the results are sent. */
    decision: { type: String, enum: ['accepted', 'declined', null], default: null },
    reason: { type: String, trim: true, maxlength: 300, default: '' },
    pitch: { type: String, trim: true, maxlength: 500, default: '' },
    adsConsent: { type: Boolean, default: false },
    invite: {
      type: new Schema(
        {
          message: { type: String, trim: true, maxlength: 300, default: '' },
          reservedUntil: { type: Date, default: null },
          by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
        },
        { _id: false }
      ),
      default: null,
    },
    appliedAt: { type: Date, default: null },
    resultSentAt: { type: Date, default: null },
    acceptedAt: { type: Date, default: null },
    withdrawnAt: { type: Date, default: null },
    withdrawReason: { type: String, trim: true, maxlength: 300, default: '' },
    order: { type: Schema.Types.ObjectId, ref: 'Order', default: null },
    needsAddress: { type: Boolean, default: false },
    receivedAt: { type: Date, default: null },
    deliverBy: { type: Date, default: null },
    sales: {
      type: new Schema(
        { value: { type: Number, default: 0 }, reached: { type: Boolean, default: false }, reachedAt: { type: Date, default: null }, windowStart: { type: Date, default: null }, windowEnd: { type: Date, default: null } },
        { _id: false }
      ),
      default: null,
    },
    award: { type: Schema.Types.ObjectId, ref: 'CommissionTransaction', default: null },
    doneAt: { type: Date, default: null },
    /** Phase 5: what this task owes and where it stands (set once accepted). */
    delivery: { type: deliverySchema, default: null },
    /** Sample row of src/scripts/partnerDemo.js. */
    demo: { type: Boolean, default: false },
  },
  { timestamps: true }
);

entrySchema.index({ campaign: 1, partner: 1 }, { unique: true });

const CampaignEntry = mongoose.model('CampaignEntry', entrySchema);
export default CampaignEntry;
