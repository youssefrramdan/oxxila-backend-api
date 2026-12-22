// src/models/KnowledgeMedia.js
//
// A marketing picture the partners may download. The file is on Cloudinary; the other sizes come from its address.
import mongoose from 'mongoose';
import { seedIndex, sharedFields } from './KnowledgeEntry.js';

const { Schema } = mongoose;

const knowledgeMediaSchema = new Schema(
  {
    /** null = the brand (logo, general pictures). */
    product: { type: Schema.Types.ObjectId, ref: 'Product', default: null },
    titleAr: { type: String, required: true, trim: true, maxlength: 120 },
    titleEn: { type: String, trim: true, maxlength: 120, default: '' },
    url: { type: String, required: true },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    bytes: { type: Number, default: null },
    keywords: { type: [{ type: String, trim: true, maxlength: 60 }], default: [] },
    ...sharedFields,
  },
  { timestamps: true }
);

knowledgeMediaSchema.index({ product: 1, archivedAt: 1, order: 1 });
knowledgeMediaSchema.index(...seedIndex);

export default mongoose.model('KnowledgeMedia', knowledgeMediaSchema);
