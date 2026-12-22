// src/models/PartnerDemo.js — one partner showing sample data (src/scripts/partnerDemo.js).
//
// `orders` are the partner's sample products: same shape as an Order, kept here so the store never sees them.
// `before` is what the partner had, put back when the sample data is removed.
import mongoose from 'mongoose';

const partnerDemoSchema = new mongoose.Schema(
  {
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    before: { type: mongoose.Schema.Types.Mixed, default: {} },
    orders: { type: [mongoose.Schema.Types.Mixed], default: [] },
  },
  { timestamps: true }
);

const PartnerDemo = mongoose.model('PartnerDemo', partnerDemoSchema);
export default PartnerDemo;
