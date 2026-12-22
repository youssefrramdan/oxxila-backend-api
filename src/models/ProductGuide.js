// src/models/ProductGuide.js
//
// What a partner should know about one product. Its name, photo, price and full ingredient list stay on the Product.
import mongoose from 'mongoose';
import { seedIndex, sharedFields } from './KnowledgeEntry.js';

const { Schema } = mongoose;

const line = new Schema({ ar: { type: String, trim: true, maxlength: 400, default: '' }, en: { type: String, trim: true, maxlength: 400, default: '' } }, { _id: false });
const lines = { type: [line], default: [] };
/** The lists of a guide, in the order they are read. */
export const GUIDE_LISTS = ['forWho', 'notFor', 'steps', 'cautions', 'say', 'dontSay'];

const productGuideSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true, unique: true },
    /** A short name for the knowledge center; empty = the store's name. */
    nameAr: { type: String, trim: true, maxlength: 80, default: '' },
    nameEn: { type: String, trim: true, maxlength: 80, default: '' },
    /** One short line for the card. */
    taglineAr: { type: String, trim: true, maxlength: 160, default: '' },
    taglineEn: { type: String, trim: true, maxlength: 160, default: '' },
    summaryAr: { type: String, trim: true, maxlength: 1500, default: '' },
    summaryEn: { type: String, trim: true, maxlength: 1500, default: '' },
    /** Its place in the routine: when, before what and after what. */
    routineAr: { type: String, trim: true, maxlength: 400, default: '' },
    routineEn: { type: String, trim: true, maxlength: 400, default: '' },
    ...Object.fromEntries(GUIDE_LISTS.map((key) => [key, lines])),
    ingredients: {
      type: [
        new Schema(
          {
            nameAr: { type: String, trim: true, maxlength: 80, default: '' },
            nameEn: { type: String, trim: true, maxlength: 80, default: '' },
            textAr: { type: String, trim: true, maxlength: 400, default: '' },
            textEn: { type: String, trim: true, maxlength: 400, default: '' },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    keywords: { type: [{ type: String, trim: true, maxlength: 60 }], default: [] },
    ...sharedFields,
  },
  { timestamps: true }
);

productGuideSchema.index(...seedIndex);

export default mongoose.model('ProductGuide', productGuideSchema);
