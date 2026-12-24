// src/models/workFields.js — fields a campaign and a challenge share: who approved it, and the lock used while a budget is counted.
import mongoose from 'mongoose';

const { Schema } = mongoose;
const person = { type: Schema.Types.ObjectId, ref: 'User', default: null };

/** Sent by someone who cannot approve money, approved or sent back by someone who can. null = from before approvals. */
export const approvalField = {
  type: new Schema(
    {
      state: { type: String, enum: ['waiting', 'approved', 'returned'], required: true },
      askedBy: person,
      askedAt: { type: Date, default: null },
      by: person,
      at: { type: Date, default: null },
      note: { type: String, trim: true, maxlength: 300, default: '' },
    },
    { _id: false }
  ),
  default: null,
};

/** Held for a moment while places or prizes are counted (services/partners/budget.js). */
export const lockField = { type: new Schema({ key: String, until: Date }, { _id: false }), default: null, select: false };
