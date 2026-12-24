// src/models/PartnerContest.js — the winner of the best video of one month. The month is the id, so it has one winner.
import mongoose from 'mongoose';

const { Schema } = mongoose;

const partnerContestSchema = new Schema(
  {
    /** YYYY-MM, Cairo. */
    _id: { type: String, match: /^\d{4}-\d{2}$/ },
    partner: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    content: { type: Schema.Types.ObjectId, ref: 'PartnerContent', required: true },
    /** As they were when the winner was approved. */
    prize: { type: Number, required: true, min: 1 },
    score: { type: Number, required: true },
    entries: { type: Number, required: true },
    by: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** Set once the prize is in the wallet and the partner was told; until then the hourly job tries again. */
    paidAt: { type: Date, default: null },
  },
  { timestamps: true }
);

partnerContestSchema.index({ partner: 1 });

export default mongoose.model('PartnerContest', partnerContestSchema);
