// src/models/HowGuide.js
//
// How one part of the partner programme works (campaigns, challenges, money…): the idea, steps with pictures of the
// dashboard, an example and common mistakes. One per topic. The «؟» marks on the dashboard open a topic or one step.
import mongoose from 'mongoose';
import { HOW_TOPICS } from '../constants/howTopics.js';
import { seedIndex, sharedFields } from './KnowledgeEntry.js';

const { Schema } = mongoose;

const text = (maxlength) => ({ type: String, trim: true, maxlength, default: '' });
const picture = new Schema({ url: { type: String, required: true }, width: { type: Number, default: null }, height: { type: Number, default: null } }, { _id: false });

const stepSchema = new Schema(
  {
    /** What a «؟» on the dashboard points at; the team's own steps have none. */
    key: { type: String, trim: true, maxlength: 40, default: '' },
    titleAr: text(120),
    titleEn: text(120),
    textAr: text(700),
    textEn: text(700),
    imageAr: { type: picture, default: null },
    imageEn: { type: picture, default: null },
  },
  { _id: false }
);
const lineSchema = new Schema({ ar: text(400), en: text(400) }, { _id: false });

const howGuideSchema = new Schema(
  {
    topic: { type: String, enum: HOW_TOPICS, required: true, unique: true },
    titleAr: { type: String, required: true, trim: true, maxlength: 120 },
    titleEn: text(120),
    introAr: text(600),
    introEn: text(600),
    steps: { type: [stepSchema], default: [] },
    exampleAr: text(900),
    exampleEn: text(900),
    mistakes: { type: [lineSchema], default: [] },
    keywords: { type: [{ type: String, trim: true, maxlength: 60 }], default: [] },
    ...sharedFields,
  },
  { timestamps: true }
);

howGuideSchema.index(...seedIndex);

export default mongoose.model('HowGuide', howGuideSchema);
