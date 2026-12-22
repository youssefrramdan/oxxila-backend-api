// src/models/ChallengeAward.js
import mongoose from 'mongoose';

/**
 * A partner reached one level of a challenge in one period. `pending` while the orders that
 * reached it are not all delivered; `confirmed` pays it; `cancelled` if the count fell below.
 */
const challengeAwardSchema = new mongoose.Schema(
  {
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    challenge: { type: mongoose.Schema.Types.ObjectId, ref: 'PartnerChallenge', required: true },
    periodKey: { type: String, required: true }, // e.g. 2026-12-13, 2026-W50, 2026-12, range
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    level: { type: Number, required: true, min: 0 },
    target: { type: Number, required: true },
    rewardType: { type: String, enum: ['cash', 'boost', 'points'], required: true },
    value: { type: Number, required: true },
    status: { type: String, enum: ['pending', 'confirmed', 'cancelled'], default: 'pending', index: true },
    confirmedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    /** Sample row of src/scripts/partnerDemo.js. */
    demo: { type: Boolean, default: false },
  },
  { timestamps: true }
);

challengeAwardSchema.index({ partner: 1, challenge: 1, periodKey: 1, level: 1 }, { unique: true });

const ChallengeAward = mongoose.model('ChallengeAward', challengeAwardSchema);
export default ChallengeAward;
