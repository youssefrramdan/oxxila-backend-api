// src/models/PointsTransaction.js
import mongoose from 'mongoose';

export const POINTS_KINDS = [
  'referral_first', // a new customer's first order used my code
  'referral_repeat', // an existing customer used my code
  'referral_self', // I used my own code
  'purchase', // my own delivered order
  'signup_bonus',
  'redeem', // spent on a reward (negative)
  'admin_adjust',
  'reversal', // claw-back of confirmed points (negative)
  'partner_challenge', // certified partner won points in a challenge
];

/**
 * Points ledger. Earning rows start `pending` and become `confirmed` when the order is delivered
 * (that is when `User.pointsBalance` moves); cancelled/returned orders mark them `reversed`.
 */
const pointsTransactionSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    points: { type: Number, required: true }, // signed
    kind: { type: String, enum: POINTS_KINDS, required: true },
    status: { type: String, enum: ['pending', 'confirmed', 'reversed'], default: 'confirmed', index: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    /** The customer who placed the order (for referral rows). */
    buyer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    coupon: { type: mongoose.Schema.Types.ObjectId, ref: 'Coupon', default: null },
    reward: { type: mongoose.Schema.Types.ObjectId, ref: 'Reward', default: null },
    note: { type: String, trim: true, maxlength: 200, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    /** Confirmed balance right after this row took effect (null while pending). */
    balanceAfter: { type: Number, default: null },
    confirmedAt: { type: Date, default: null },
    reversedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

pointsTransactionSchema.index({ user: 1, createdAt: -1 });
// One earning row per (order, user, kind) — makes order hooks idempotent.
pointsTransactionSchema.index(
  { order: 1, user: 1, kind: 1 },
  {
    unique: true,
    partialFilterExpression: {
      order: { $type: 'objectId' },
      kind: { $in: ['referral_first', 'referral_repeat', 'referral_self', 'purchase'] },
    },
  }
);
pointsTransactionSchema.index(
  { user: 1, kind: 1 },
  { unique: true, partialFilterExpression: { kind: 'signup_bonus' } }
);

const PointsTransaction = mongoose.model('PointsTransaction', pointsTransactionSchema);
export default PointsTransaction;
