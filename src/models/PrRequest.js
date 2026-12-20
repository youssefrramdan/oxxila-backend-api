// src/models/PrRequest.js
//
// One partner's request inside one PR batch (with the idea), or an invitation to it.
import mongoose from 'mongoose';
import deliverySchema from './deliverySchema.js';

export const REQUEST_STATUSES = ['invited', 'applied', 'accepted', 'next', 'declined', 'withdrawn', 'invite_declined', 'expired', 'done'];

const { Schema } = mongoose;

const requestSchema = new Schema(
  {
    batch: { type: Schema.Types.ObjectId, ref: 'PrBatch', required: true, index: true },
    partner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    source: { type: String, enum: ['applied', 'invited', 'moved'], default: 'applied' },
    status: { type: String, enum: REQUEST_STATUSES, required: true },
    product: { type: Schema.Types.ObjectId, ref: 'Product', default: null },
    format: { type: String, enum: ['reel', 'post', 'stories3', null], default: null },
    idea: {
      type: new Schema(
        {
          hook: { type: String, trim: true, maxlength: 300, default: '' },
          shows: { type: String, trim: true, maxlength: 500, default: '' },
          why: { type: String, trim: true, maxlength: 300, default: '' },
          extra: { type: String, trim: true, maxlength: 300, default: '' },
        },
        { _id: false }
      ),
      default: () => ({}),
    },
    adsConsent: { type: Boolean, default: false },
    rating: { type: String, enum: ['strong', 'good', 'weak', null], default: null },
    note: { type: String, trim: true, maxlength: 300, default: '' },
    decision: { type: String, enum: ['accepted', 'next', 'declined', null], default: null },
    reason: { type: String, trim: true, maxlength: 300, default: '' },
    invite: {
      type: new Schema(
        {
          message: { type: String, trim: true, maxlength: 300, default: '' },
          reservedUntil: { type: Date, default: null },
          by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          products: { type: [{ type: Schema.Types.ObjectId, ref: 'Product' }], default: [] },
        },
        { _id: false }
      ),
      default: null,
    },
    movedFrom: { type: Schema.Types.ObjectId, ref: 'PrBatch', default: null },
    resultSentAt: { type: Date, default: null },
    acceptedAt: { type: Date, default: null },
    withdrawnAt: { type: Date, default: null },
    withdrawReason: { type: String, trim: true, maxlength: 300, default: '' },
    order: { type: Schema.Types.ObjectId, ref: 'Order', default: null },
    needsAddress: { type: Boolean, default: false },
    receivedAt: { type: Date, default: null },
    deliverBy: { type: Date, default: null },
    /** Phase 5: what this task owes and where it stands (set once accepted). */
    delivery: { type: deliverySchema, default: null },
  },
  { timestamps: true }
);

requestSchema.index({ batch: 1, partner: 1 }, { unique: true });

const PrRequest = mongoose.model('PrRequest', requestSchema);
export default PrRequest;
