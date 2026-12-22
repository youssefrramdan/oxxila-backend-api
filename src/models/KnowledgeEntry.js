// src/models/KnowledgeEntry.js
//
// One piece of the knowledge center: a question with its answer (`faq`) or a ready text to copy (`template`).
// Not the store's product questions: those are the FAQ model.
import mongoose from 'mongoose';
import { HOW_TOPICS } from '../constants/howTopics.js';

const { Schema } = mongoose;

export const KNOWLEDGE_VISIBILITY = ['partners', 'team', 'hidden'];
export const KNOWLEDGE_SECTIONS = ['products', 'usage', 'safety', 'orders', 'partnership', 'content'];
export const TEMPLATE_FORMATS = ['post', 'reel', 'story', 'idea'];

/** The fields every knowledge document has: who sees it, its place, and where it came from. */
export const sharedFields = {
  visibility: { type: String, enum: KNOWLEDGE_VISIBILITY, default: 'partners' },
  order: { type: Number, default: 0 },
  /** Set on what the seed wrote, so running it again never adds the same thing twice. */
  seedKey: { type: String },
  /** Deleted by the team. Kept, so the seed does not bring it back. */
  archivedAt: { type: Date, default: null },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
};
export const seedIndex = [{ seedKey: 1 }, { unique: true, partialFilterExpression: { seedKey: { $type: 'string' } } }];

const knowledgeEntrySchema = new Schema(
  {
    kind: { type: String, enum: ['faq', 'template'], required: true },
    /** Questions only. */
    section: { type: String, enum: [...KNOWLEDGE_SECTIONS, null], default: null },
    /** Questions only: also shown under this «how it works» guide. */
    topic: { type: String, enum: [...HOW_TOPICS, null], default: null },
    /** Ready texts only. */
    format: { type: String, enum: [...TEMPLATE_FORMATS, null], default: null },
    /** null = about the brand or the programme, not one product. */
    product: { type: Schema.Types.ObjectId, ref: 'Product', default: null },
    titleAr: { type: String, required: true, trim: true, maxlength: 200 },
    titleEn: { type: String, trim: true, maxlength: 200, default: '' },
    bodyAr: { type: String, required: true, trim: true, maxlength: 4000 },
    bodyEn: { type: String, trim: true, maxlength: 4000, default: '' },
    /** Other words people use for it; only the search reads them. */
    keywords: { type: [{ type: String, trim: true, maxlength: 60 }], default: [] },
    /** Shown on the first page of the knowledge center. */
    featured: { type: Boolean, default: false },
    ...sharedFields,
  },
  { timestamps: true }
);

knowledgeEntrySchema.index({ kind: 1, archivedAt: 1, order: 1 });
knowledgeEntrySchema.index(...seedIndex);

export default mongoose.model('KnowledgeEntry', knowledgeEntrySchema);
