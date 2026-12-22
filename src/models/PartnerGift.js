// src/models/PartnerGift.js
//
// A gift of products from the team to one partner. Ships as a PR order once the partner has an address.
import mongoose from 'mongoose';

const giftSchema = new mongoose.Schema(
  {
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    items: {
      type: [new mongoose.Schema({ product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true }, qty: { type: Number, min: 1, default: 1 } }, { _id: false })],
      default: [],
    },
    message: { type: String, trim: true, maxlength: 300, default: '' },
    status: { type: String, enum: ['waiting_address', 'ordered', 'declined', 'cancelled'], default: 'waiting_address', index: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    receivedAt: { type: Date, default: null },
    /** Sample row of src/scripts/partnerDemo.js. */
    demo: { type: Boolean, default: false },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

const PartnerGift = mongoose.model('PartnerGift', giftSchema);
export default PartnerGift;
