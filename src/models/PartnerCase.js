// src/models/PartnerCase.js — something about a partner's order, or about the partner, that the team should look at.
// Written by services/partners/risk.js. Only facts are kept (which rule, how much), never a copy of a phone or an address.
import mongoose from 'mongoose';

export const CASE_STATUSES = [
  'open',
  'released', // looked at: nothing wrong
  'refused', // the order's commission was cancelled
  'moot', // the order was cancelled or came back before anyone decided
];

const ref = (model) => ({ type: mongoose.Schema.Types.ObjectId, ref: model, default: null });

const partnerCaseSchema = new mongoose.Schema(
  {
    /** The same finding twice is one case, and one that was decided is not opened again. */
    key: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['order', 'partner'], required: true },
    partner: { ...ref('User'), required: true },
    /** The second partner, when two share a wallet, phone or address. */
    other: ref('User'),
    order: ref('Order'),
    level: { type: String, enum: ['high', 'medium'], required: true },
    score: { type: Number, required: true },
    signals: {
      type: [new mongoose.Schema({ rule: { type: String, required: true }, score: Number, value: Number, limit: Number, count: Number, total: Number, hours: Number }, { _id: false })],
      default: [],
    },
    /** The commission waits for the decision. */
    held: { type: Boolean, default: false },
    status: { type: String, enum: CASE_STATUSES, default: 'open' },
    note: { type: String, trim: true, maxlength: 300, default: '' },
    decidedBy: ref('User'),
    decidedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
partnerCaseSchema.index({ status: 1, createdAt: -1 });
partnerCaseSchema.index({ partner: 1, status: 1 });
partnerCaseSchema.index({ order: 1 }, { partialFilterExpression: { order: { $type: 'objectId' } } });

export default mongoose.model('PartnerCase', partnerCaseSchema);
