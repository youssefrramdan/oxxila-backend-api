// src/models/WithdrawalRequest.js
import mongoose from 'mongoose';

/** A partner asks to be paid; the team approves, then transfers (with a reference and a receipt), or rejects. */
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
      enum: ['pending', 'approved', 'paid', 'rejected', 'cancelled'],
      default: 'pending',
      index: true,
    },
    reference: { type: String, trim: true, maxlength: 120, default: '' },
    /** `reference` as compared (payouts.js referenceKeyOf): one bank transfer pays one request. */
    referenceKey: { type: String, default: undefined },
    /** The partner's id while the request is open: a partner has one open request at a time. */
    openKey: { type: String, default: undefined },
    /** Picture or PDF of the transfer. */
    receipt: { type: mongoose.Schema.Types.ObjectId, ref: 'MediaFile', default: null },
    adminNote: { type: String, trim: true, maxlength: 300, default: '' },
    processedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    approvedAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },
    rejectedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    /** Asked for from sample money (src/scripts/partnerDemo.js): nothing should be transferred. */
    demo: { type: Boolean, default: false },
  },
  { timestamps: true }
);

withdrawalRequestSchema.index({ partner: 1, createdAt: -1 });
withdrawalRequestSchema.index({ openKey: 1 }, { unique: true, partialFilterExpression: { openKey: { $type: 'string' } } });
withdrawalRequestSchema.index({ referenceKey: 1 }, { unique: true, partialFilterExpression: { referenceKey: { $type: 'string' } } });

const WithdrawalRequest = mongoose.model('WithdrawalRequest', withdrawalRequestSchema);
export default WithdrawalRequest;
