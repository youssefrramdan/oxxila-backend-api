// src/models/CommissionTransaction.js
import mongoose from 'mongoose';

export const COMMISSION_KINDS = [
  'order', // commission on an order placed with the partner's code
  'challenge', // cash prize from a challenge
  'bonus', // manual bonus from the admin (positive)
  'deduction', // manual deduction from the admin (negative)
];

/**
 * Partner money ledger (EGP). Credits move:
 *   pending (order not delivered yet) → available (delivered) ; or → reversed (cancelled / returned).
 *   'holding' is legacy (an old returns-window hold) and is released to available on read.
 * Withdrawals live in WithdrawalRequest and are subtracted from the available total.
 */
const commissionTransactionSchema = new mongoose.Schema(
  {
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    kind: { type: String, enum: COMMISSION_KINDS, required: true },
    amount: { type: Number, required: true }, // signed EGP
    status: {
      type: String,
      enum: ['pending', 'holding', 'available', 'reversed'],
      default: 'pending',
      index: true,
    },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    buyer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    /** Order rows: commission base (after discounts, no shipping) and the % used. */
    base: { type: Number, default: null },
    rate: { type: Number, default: null },
    /** Part of `rate` that came from challenge boosts. */
    boost: { type: Number, default: 0 },
    award: { type: mongoose.Schema.Types.ObjectId, ref: 'ChallengeAward', default: null },
    availableAt: { type: Date, default: null },
    note: { type: String, trim: true, maxlength: 200, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reversedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

commissionTransactionSchema.index({ partner: 1, createdAt: -1 });
commissionTransactionSchema.index(
  { order: 1, kind: 1 },
  { unique: true, partialFilterExpression: { kind: 'order' } }
);
commissionTransactionSchema.index(
  { award: 1 },
  { unique: true, partialFilterExpression: { award: { $type: 'objectId' } } }
);

const CommissionTransaction = mongoose.model('CommissionTransaction', commissionTransactionSchema);
export default CommissionTransaction;
