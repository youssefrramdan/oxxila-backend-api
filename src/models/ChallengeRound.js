// src/models/ChallengeRound.js
import mongoose from 'mongoose';

/**
 * What happened in one finished round of a challenge (one day / week / month, or the whole dated
 * range): who joined, who reached the goal, who was close, the winner, and the final ranking.
 * Written once, when the round ends (maintenance job) or the first time someone asks (lazy).
 */
const rowSchema = new mongoose.Schema(
  {
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    name: String,
    code: String,
    rank: Number,
    value: Number, // live count at the end (orders not cancelled)
    delivered: Number,
    levelsReached: Number, // how many levels of the ladder were reached
    goal: Number, // the target they were heading for (next level, or the last one)
    status: { type: String, enum: ['reached', 'close', 'started'] },
    lastAt: Date,
  },
  { _id: false }
);

const challengeRoundSchema = new mongoose.Schema(
  {
    challenge: { type: mongoose.Schema.Types.ObjectId, ref: 'PartnerChallenge', required: true },
    periodKey: { type: String, required: true },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    /** Copy of the challenge as it was, so the history survives edits and removal. */
    name: { ar: String, en: String },
    period: { type: String, enum: ['day', 'week', 'month', 'range'] },
    metric: String,
    levels: [{ _id: false, target: Number, rewardType: String, value: Number }],
    eligible: { type: Number, default: 0 },
    joined: { type: Number, default: 0 },
    reached: { type: Number, default: 0 },
    close: { type: Number, default: 0 },
    notStarted: { type: Number, default: 0 },
    first: { type: new mongoose.Schema({ partner: mongoose.Schema.Types.ObjectId, name: String, code: String, value: Number }, { _id: false }), default: null },
    /** Awards at the moment of the snapshot; the live numbers are recounted on read. */
    awards: { type: Number, default: 0 },
    ranking: { type: [rowSchema], default: [] },
    /** Those who could join and did not. Missing on rounds saved before this was kept. */
    idle: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], default: undefined },
    source: { type: String, enum: ['job', 'lazy'], default: 'job' },
  },
  { timestamps: true }
);

challengeRoundSchema.index({ challenge: 1, periodKey: 1 }, { unique: true });
challengeRoundSchema.index({ periodEnd: -1 });

const ChallengeRound = mongoose.model('ChallengeRound', challengeRoundSchema);
export default ChallengeRound;
