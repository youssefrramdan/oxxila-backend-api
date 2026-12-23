// src/models/KnowledgeMedia.js
//
// Something the partners may download: a marketing picture (on Cloudinary; the other sizes come from its
// address) or a video of the store's media library (`file`).
import mongoose from 'mongoose';
import { seedIndex, sharedFields } from './KnowledgeEntry.js';

const { Schema } = mongoose;

const knowledgeMediaSchema = new Schema(
  {
    /** null = the brand (logo, general pictures). */
    product: { type: Schema.Types.ObjectId, ref: 'Product', default: null },
    titleAr: { type: String, required: true, trim: true, maxlength: 120 },
    titleEn: { type: String, trim: true, maxlength: 120, default: '' },
    /** Pictures only. */
    url: { type: String, default: null, required: [function () { return !this.file; }, 'A picture needs its address'] },
    /** Videos only. */
    file: { type: Schema.Types.ObjectId, ref: 'MediaFile', default: null },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    bytes: { type: Number, default: null },
    keywords: { type: [{ type: String, trim: true, maxlength: 60 }], default: [] },
    ...sharedFields,
  },
  { timestamps: true }
);

knowledgeMediaSchema.index({ product: 1, archivedAt: 1, order: 1 });
knowledgeMediaSchema.index({ file: 1 }, { unique: true, partialFilterExpression: { file: { $type: 'objectId' } } });
knowledgeMediaSchema.index(...seedIndex);

export default mongoose.model('KnowledgeMedia', knowledgeMediaSchema);
