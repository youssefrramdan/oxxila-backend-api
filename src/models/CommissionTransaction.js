// src/models/CommissionTransaction.js
import mongoose from 'mongoose';

export const COMMISSION_KINDS = [
  'order', // commission on an order placed with the partner's code
  'challenge', // cash prize from a challenge
  'campaign', // cash reward of a campaign (content approved / sales target reached)
  'bonus', // manual bonus from the admin (positive)
  'deduction', // manual deduction from the admin (negative)
  'reversal', // takes back (or gives again) part of another row, `reverses`
];

/**
 * Partner money ledger (EGP). Credits move:
 *   pending (order not delivered yet) → holding (delivered, inside the returns window) → available ;
 *   or → reversed (cancelled / returned before it became available).
 * An available row is never edited: what changes after that is a `reversal` row. See services/partners/ledger.js.
 * Withdrawals live in WithdrawalRequest and are subtracted from the available total.
 */
const commissionTransactionSchema = new mongoose.Schema(
  {
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    kind: { type: String, enum: COMMISSION_KINDS, required: true },
    /** What this row is for, unique: the same event twice writes one row. */
    key: { type: String, default: undefined },
    /** Reversal rows: the row they correct. */
    reverses: { type: mongoose.Schema.Types.ObjectId, ref: 'CommissionTransaction', default: null },
    amount: { type: Number, required: true }, // signed EGP
    status: {
      type: String,
      enum: ['pending', 'holding', 'available', 'reversed'],
      default: 'pending',
      index: true,
    },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    buyer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    /** Order rows: where the partner's link was shared (constants/shareSources.js); null = direct. */
    via: { type: String, default: null },
    /** Sample row of src/scripts/partnerDemo.js: there is no such order, so what its row shows is kept here. */
    demo: { type: new mongoose.Schema({ customer: String, order: mongoose.Schema.Types.ObjectId, orderStatus: String, deliveredAt: Date }, { _id: false }), default: undefined },
    /** Order rows: commission base (after discounts, no shipping) and the % used. */
    base: { type: Number, default: null },
    rate: { type: Number, default: null },
    /** The rate before a limit of the owner cut it (services/partners/caps.js); null = not cut. */
    cappedFrom: { type: Number, default: null },
    /** What the store kept of the order after goods and commission, in %; null = not checked, or a cost is missing. */
    margin: { type: Number, default: null },
    lowMargin: { type: Boolean, default: false },
    /** The team's review of the order (services/partners/risk.js): open = waits for a decision, whatever the date. */
    review: { type: String, enum: ['open', 'released', 'refused', null], default: null },
    /** When the order was checked for a sale that is not one. */
    checkedAt: { type: Date, default: null },
    /** Part of `base` that was returned. */
    returnedBase: { type: Number, default: 0 },
    /** Order rows: when it was delivered, and when its returns window ends. */
    deliveredAt: { type: Date, default: null },
    releaseAt: { type: Date, default: null },
    /** Part of `rate` that came from challenge boosts. */
    boost: { type: Number, default: 0 },
    /** Boost campaign: the order's commission split by line, { product, base, rate }. */
    lines: { type: [new mongoose.Schema({ product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' }, base: Number, rate: Number, campaign: { type: mongoose.Schema.Types.ObjectId, ref: 'PartnerCampaign', default: null } }, { _id: false })], default: undefined },
    campaignBoost: { type: mongoose.Schema.Types.ObjectId, ref: 'PartnerCampaign', default: null },
    campaign: { type: mongoose.Schema.Types.ObjectId, ref: 'PartnerCampaign', default: null },
    entry: { type: mongoose.Schema.Types.ObjectId, ref: 'CampaignEntry', default: null },
    award: { type: mongoose.Schema.Types.ObjectId, ref: 'ChallengeAward', default: null },
    availableAt: { type: Date, default: null },
    /** When the partner was told it is available (services/partners/automation.js). */
    toldAt: { type: Date, default: null },
    /** When the partner was told about the sale itself. */
    saleToldAt: { type: Date, default: null },
    note: { type: String, trim: true, maxlength: 200, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reversedAt: { type: Date, default: null },
    /** Taken back in full after it was available; the reversal row has the money. */
    voidedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

commissionTransactionSchema.index({ partner: 1, createdAt: -1 });
commissionTransactionSchema.index({ status: 1, releaseAt: 1 });
commissionTransactionSchema.index({ review: 1 }, { partialFilterExpression: { review: { $type: 'string' } } });
commissionTransactionSchema.index({ key: 1 }, { unique: true, partialFilterExpression: { key: { $type: 'string' } } });
commissionTransactionSchema.index({ reverses: 1 }, { partialFilterExpression: { reverses: { $type: 'objectId' } } });
commissionTransactionSchema.index(
  { order: 1, kind: 1 },
  { unique: true, partialFilterExpression: { kind: 'order' } }
);
commissionTransactionSchema.index(
  { entry: 1 },
  { unique: true, partialFilterExpression: { entry: { $type: 'objectId' } } }
);
commissionTransactionSchema.index(
  { award: 1 },
  { unique: true, partialFilterExpression: { award: { $type: 'objectId' } } }
);

const CommissionTransaction = mongoose.model('CommissionTransaction', commissionTransactionSchema);
export default CommissionTransaction;
