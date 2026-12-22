// src/models/WithdrawalRequest.js
import mongoose from 'mongoose';

/** A partner asks to be paid; the admin approves, transfers (with a reference) or rejects. */
const withdrawalRequestSchema = new mongoose.Schema(
  {
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    amount: { type: Number, required: true, min: 1 },
    /** Snapshot of the payout method at request time. */
    method: {
      type: { type: String, enum: ['wallet', 'instapay', 'bank'], required: true },
      account: { type: String, required: true },
      holderName: { type: String, default: '' },
      bankName: { type: String, default: '' },
      provider: { type: String, default: '' },
    },
    status: {
      type: String,
      enum: ['pending', 'approved', 'paid', 'rejected'],
      default: 'pending',
      index: true,
    },
    reference: { type: String, trim: true, maxlength: 120, default: '' },
    adminNote: { type: String, trim: true, maxlength: 300, default: '' },
    processedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    approvedAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },
    rejectedAt: { type: Date, default: null },
    /** Asked for from sample money (src/scripts/partnerDemo.js): nothing should be transferred. */
    demo: { type: Boolean, default: false },
  },
  { timestamps: true }
);

withdrawalRequestSchema.index({ partner: 1, createdAt: -1 });

const WithdrawalRequest = mongoose.model('WithdrawalRequest', withdrawalRequestSchema);
export default WithdrawalRequest;
