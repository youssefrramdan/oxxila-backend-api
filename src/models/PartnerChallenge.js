// src/models/PartnerChallenge.js
import mongoose from 'mongoose';
import { approvalField, lockField } from './workFields.js';

export const CHALLENGE_PERIODS = ['day', 'week', 'month', 'range'];
export const CHALLENGE_METRICS = ['orders', 'newCustomers', 'sales', 'content'];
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
    /** Phase 3: a line or two that encourage the partner, and the rules shown on the challenge page. */
    descAr: { type: String, trim: true, maxlength: 300, default: '' },
    descEn: { type: String, trim: true, maxlength: 300, default: '' },
    rules: {
      type: [new mongoose.Schema({ ar: { type: String, trim: true, maxlength: 200, default: '' }, en: { type: String, trim: true, maxlength: 200, default: '' } }, { _id: false })],
      default: [],
      validate: [(v) => v.length <= 8, 'Add up to 8 rules'],
    },
    /** Set when the team removes a challenge that already paid someone: hidden from lists, history stays. */
    archivedAt: { type: Date, default: null },
    period: { type: String, enum: CHALLENGE_PERIODS, required: true },
    metric: { type: String, enum: CHALLENGE_METRICS, default: 'orders' },
    levels: {
      type: [levelSchema],
      validate: [(v) => Array.isArray(v) && v.length >= 1 && v.length <= 8, 'Add 1 to 8 levels'],
    },
    /** The most its prizes may add up to over its whole life; null = no limit. `fullAt`: when a prize was refused for it. */
    budget: {
      type: new mongoose.Schema(
        { cash: { type: Number, min: 0, default: null }, points: { type: Number, min: 0, default: null }, fullAt: { type: Date, default: null } },
        { _id: false }
      ),
      default: () => ({}),
    },
    /** While it waits for approval `isActive` is false. */
    approval: approvalField,
    lock: lockField,
    /** all = every partner (minus the ones who have it hidden); some = only `partners`. */
    audience: { type: String, enum: ['all', 'some'], default: 'all' },
    partners: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], default: [] },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    isActive: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
    /** Written by src/scripts/partnerDemo.js: its key there. `demo` while it is only shown to one partner with sample data. */
    seedKey: { type: String, default: null },
    demo: { type: Boolean, default: false },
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
