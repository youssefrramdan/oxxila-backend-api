// src/models/PartnerChallenge.js
import mongoose from 'mongoose';

export const CHALLENGE_PERIODS = ['day', 'week', 'month', 'range'];
export const CHALLENGE_METRICS = ['orders', 'newCustomers', 'sales'];
export const CHALLENGE_REWARDS = ['cash', 'boost', 'points'];

/**
 * A goal partners reach automatically from orders placed with their code.
 * One level = a normal challenge; several levels = a ladder (each level pays once per period).
 * Period: day / week (Sat–Fri) / month (Cairo time) repeat; range = startsAt..endsAt once.
 */
const levelSchema = new mongoose.Schema(
  {
    target: { type: Number, required: true, min: 1 },
    rewardType: { type: String, enum: CHALLENGE_REWARDS, required: true },
    /** cash: EGP; boost: extra commission % until the period ends; points: loyalty points. */
    value: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const partnerChallengeSchema = new mongoose.Schema(
  {
    nameAr: { type: String, trim: true, required: true, maxlength: 80 },
    nameEn: { type: String, trim: true, required: true, maxlength: 80 },
    period: { type: String, enum: CHALLENGE_PERIODS, required: true },
    metric: { type: String, enum: CHALLENGE_METRICS, default: 'orders' },
    levels: {
      type: [levelSchema],
      validate: [(v) => Array.isArray(v) && v.length >= 1 && v.length <= 8, 'Add 1 to 8 levels'],
    },
    /** all = every partner (minus the ones who have it hidden); some = only `partners`. */
    audience: { type: String, enum: ['all', 'some'], default: 'all' },
    partners: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], default: [] },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    isActive: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

partnerChallengeSchema.pre('validate', function validateChallenge() {
  if (this.period === 'range' && (!this.startsAt || !this.endsAt || this.endsAt <= this.startsAt)) {
    this.invalidate('endsAt', 'A dated challenge needs a start and an end after it');
  }
  if (Array.isArray(this.levels)) this.levels.sort((a, b) => a.target - b.target);
});

const PartnerChallenge = mongoose.model('PartnerChallenge', partnerChallengeSchema);
export default PartnerChallenge;
