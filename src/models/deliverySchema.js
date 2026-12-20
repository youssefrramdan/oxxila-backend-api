// src/models/deliverySchema.js
//
// The `delivery` sub-document of a task: an accepted CampaignEntry (content campaign) or an accepted
// PrRequest. Phase 5, docs/partners-hub/plans/phase5-api.md §1.3.
// Rule used: "count items whose format is in anyOf" (the contract's `required` list is not stored).
import mongoose from 'mongoose';

const { Schema } = mongoose;

export const DELIVERY_STATES = ['waiting_product', 'due', 'in_review', 'changes', 'done', 'late', 'missed', 'paused', 'quit', 'cancelled'];
export const FORMATS = ['reel', 'post', 'story'];

const deliverySchema = new Schema(
  {
    anyOf: { type: [{ type: String, enum: FORMATS }], default: [] },
    count: { type: Number, min: 1, default: 1 },
    items: { type: [{ type: Schema.Types.ObjectId, ref: 'PartnerContent' }], default: [] },
    state: { type: String, enum: DELIVERY_STATES, default: 'waiting_product' },
    deliverBy: { type: Date, default: null },
    remindedAt: { type: Date, default: null },
    lateNotifiedAt: { type: Date, default: null },
    /** Last time the team pressed «ذكّره» (one per day). */
    remindedManualAt: { type: Date, default: null },
    /** `days` is the total added; `partnerUsed` = the partner's one extension is spent. */
    extension: {
      type: new Schema(
        {
          at: Date,
          days: Number,
          reason: { type: String, default: '' },
          by: { type: String, enum: ['partner', 'admin'], default: 'partner' },
          partnerUsed: { type: Boolean, default: false },
        },
        { _id: false }
      ),
      default: null,
    },
    problem: {
      type: new Schema(
        {
          kind: { type: String, enum: ['not_arrived', 'broken', 'wrong'] },
          note: { type: String, trim: true, maxlength: 500, default: '' },
          photo: { type: Schema.Types.ObjectId, ref: 'MediaFile', default: null },
          at: Date,
          state: { type: String, enum: ['open', 'resent', 'cancelled'], default: 'open' },
          answerNote: { type: String, trim: true, maxlength: 500, default: '' },
          answeredAt: { type: Date, default: null },
          newOrder: { type: Schema.Types.ObjectId, ref: 'Order', default: null },
        },
        { _id: false }
      ),
      default: null,
    },
    pausedAt: { type: Date, default: null },
    pausedLeftMs: { type: Number, default: null },
    quit: {
      type: new Schema({ at: Date, reason: { type: String, default: '' }, afterReceipt: { type: Boolean, default: true } }, { _id: false }),
      default: null,
    },
    missedAt: { type: Date, default: null },
    doneAt: { type: Date, default: null },
    onTime: { type: Boolean, default: null },
    /** The team pressed «خلص» (phase 4) without content: keep the state as done. */
    forced: { type: Boolean, default: false },
  },
  { _id: false }
);

export default deliverySchema;
