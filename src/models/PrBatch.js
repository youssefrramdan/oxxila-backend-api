// src/models/PrBatch.js
//
// A PR batch: the team lists products, partners apply with an idea, the best ideas get the product.
import mongoose from 'mongoose';

export const BATCH_STATUSES = ['draft', 'open', 'closed', 'sent', 'done'];

const { Schema } = mongoose;

const batchSchema = new Schema(
  {
    number: { type: Number, unique: true, index: true },
    titleAr: { type: String, trim: true, maxlength: 80, required: true },
    titleEn: { type: String, trim: true, maxlength: 80, required: true },
    descAr: { type: String, trim: true, maxlength: 600, default: '' },
    descEn: { type: String, trim: true, maxlength: 600, default: '' },
    ideasAr: { type: [{ type: String, trim: true, maxlength: 120 }], default: [] },
    ideasEn: { type: [{ type: String, trim: true, maxlength: 120 }], default: [] },
    coverImage: { type: String, trim: true, default: null },
    products: {
      type: [new Schema({ product: { type: Schema.Types.ObjectId, ref: 'Product', required: true }, units: { type: Number, min: 0, default: 0 } }, { _id: false })],
      default: [],
    },
    content: {
      type: new Schema(
        { min: { type: String, enum: ['reel', 'post', 'stories3'], default: 'reel' }, deliverDays: { type: Number, min: 1, default: 14 }, tag: { type: String, trim: true, default: '@oxxila.pharma' } },
        { _id: false }
      ),
      default: () => ({}),
    },
    closesAt: { type: Date, default: null },
    resultAt: { type: Date, default: null },
    shipAt: { type: Date, default: null },
    status: { type: String, enum: BATCH_STATUSES, default: 'draft', index: true },
    openedAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },
    sentAt: { type: Date, default: null },
    doneAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

const PrBatch = mongoose.model('PrBatch', batchSchema);
export default PrBatch;
