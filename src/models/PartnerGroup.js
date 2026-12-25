// src/models/PartnerGroup.js — a saved group of partners: its rules, and who was added by hand. Who is in it is worked
// out each time (services/partners/groups.js).
import mongoose from 'mongoose';

export const GROUP_ACTIVITY = ['any', 'selling', 'sleeping', 'never'];
export const GROUP_CONTENT = ['any', 'made', 'none'];

const rulesSchema = new mongoose.Schema(
  {
    /** "Lately" for the sales and content rules. */
    days: { type: Number, min: 1, max: 365, default: 30 },
    /** Level keys; empty = any level. */
    tiers: { type: [String], default: [] },
    activity: { type: String, enum: GROUP_ACTIVITY, default: 'any' },
    salesMin: { type: Number, min: 0, default: null },
    salesMax: { type: Number, min: 0, default: null },
    content: { type: String, enum: GROUP_CONTENT, default: 'any' },
    /** Became a partner in the last … days. */
    joinedDays: { type: Number, min: 1, max: 365, default: null },
    /** A payout or content that is late. */
    followUp: { type: Boolean, default: false },
  },
  { _id: false }
);

const partnerGroupSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    rules: { type: rulesSchema, required: true },
    /** Added by hand: in the group whatever the rules say. */
    people: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], default: [] },
    /** Written by src/scripts/partnerGroups.js: its key there. */
    seedKey: { type: String, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

export default mongoose.model('PartnerGroup', partnerGroupSchema);
