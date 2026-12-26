// src/models/PartnerCampaign.js
//
// A campaign the team publishes for partners: content (apply, get chosen, post), sales (reach a
// target with the code) or boost (extra commission on chosen products). See docs/partners-hub/plans/phase4-api.md.
import mongoose from 'mongoose';
import { approvalField, lockField } from './workFields.js';

export const CAMPAIGN_KINDS = ['content', 'sales', 'boost'];
export const CAMPAIGN_STATUSES = ['draft', 'review', 'scheduled', 'open', 'closed', 'running', 'done', 'cancelled'];

const { Schema } = mongoose;
const dual = new Schema({ ar: { type: String, trim: true, maxlength: 200, default: '' }, en: { type: String, trim: true, maxlength: 200, default: '' } }, { _id: false });

const campaignSchema = new Schema(
  {
    kind: { type: String, enum: CAMPAIGN_KINDS, required: true, index: true },
    titleAr: { type: String, trim: true, maxlength: 80, required: true },
    titleEn: { type: String, trim: true, maxlength: 80, required: true },
    descAr: { type: String, trim: true, maxlength: 600, default: '' },
    descEn: { type: String, trim: true, maxlength: 600, default: '' },
    goalAr: { type: String, trim: true, maxlength: 200, default: '' },
    goalEn: { type: String, trim: true, maxlength: 200, default: '' },
    dos: { type: [dual], default: [] },
    donts: { type: [dual], default: [] },
    coverImage: { type: String, trim: true, default: null },
    exampleUrl: { type: String, trim: true, default: null },
    content: {
      type: new Schema(
        {
          types: { type: [{ type: String, enum: ['reel', 'post', 'story'] }], default: [] },
          count: { type: Number, min: 1, max: 10, default: 1 },
          minSeconds: { type: Number, min: 0, default: null },
          maxSeconds: { type: Number, min: 0, default: null },
          tag: { type: String, trim: true, default: '@oxxila.pharma' },
          adLabel: { type: Boolean, default: true },
          deliverDays: { type: Number, min: 1, default: 14 },
        },
        { _id: false }
      ),
      default: null,
    },
    sales: {
      type: new Schema(
        { metric: { type: String, enum: ['orders', 'sales'], default: 'orders' }, target: { type: Number, min: 1 }, days: { type: Number, min: 1 } },
        { _id: false }
      ),
      default: null,
    },
    boost: {
      type: new Schema(
        {
          products: { type: [{ type: Schema.Types.ObjectId, ref: 'Product' }], default: [] },
          extraRate: { type: Number, min: 1, max: 30 },
          budget: { type: Number, min: 0, default: null },
          used: { type: Number, min: 0, default: 0 },
        },
        { _id: false }
      ),
      default: null,
    },
    places: { type: Number, min: 1, max: 500, default: null },
    reward: {
      type: new Schema(
        {
          cash: { type: Number, min: 0, default: 0 },
          bundle: { type: [new Schema({ product: { type: Schema.Types.ObjectId, ref: 'Product', required: true }, qty: { type: Number, min: 1, default: 1 } }, { _id: false })], default: [] },
        },
        { _id: false }
      ),
      default: () => ({ cash: 0, bundle: [] }),
    },
    /** The most the campaign may promise, in EGP and in product units; null = no limit. A boost's is `boost.budget`. */
    budget: {
      type: new Schema({ cash: { type: Number, min: 0, default: null }, units: { type: Number, min: 0, default: null } }, { _id: false }),
      default: () => ({}),
    },
    approval: approvalField,
    lock: lockField,
    audience: { type: String, enum: ['all', 'minTier', 'some'], default: 'all' },
    minTier: { type: String, trim: true, maxlength: 30, default: null },
    partners: { type: [{ type: Schema.Types.ObjectId, ref: 'User' }], default: [] },
    /** Approved now, open to partners by itself then (content and sales; a boost starts at `startsAt`). null = as soon as it is approved. */
    openAt: { type: Date, default: null },
    applyUntil: { type: Date, default: null },
    resultAt: { type: Date, default: null },
    shipAt: { type: Date, default: null },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    status: { type: String, enum: CAMPAIGN_STATUSES, default: 'draft', index: true },
    openedAt: { type: Date, default: null },
    resultSentAt: { type: Date, default: null },
    doneAt: { type: Date, default: null },
    /** Written by src/scripts/partnerDemo.js: its key there. `demo` while it is only shown to one partner with sample data: it holds no stock. */
    seedKey: { type: String, default: null },
    demo: { type: Boolean, default: false },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

const PartnerCampaign = mongoose.model('PartnerCampaign', campaignSchema);
export default PartnerCampaign;
