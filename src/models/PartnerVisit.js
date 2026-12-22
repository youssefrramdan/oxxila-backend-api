// src/models/PartnerVisit.js — visits from a partner's links: one counter per day and source. Nothing about the visitor is kept.
import mongoose from 'mongoose';
import { DIRECT, SHARE_SOURCES } from '../constants/shareSources.js';

const partnerVisitSchema = new mongoose.Schema({
  partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  /** Cairo day, 2026-12-22. */
  day: { type: String, required: true },
  via: { type: String, enum: [...SHARE_SOURCES, DIRECT], required: true },
  count: { type: Number, default: 0 },
  /** Sample numbers of src/scripts/partnerDemo.js. */
  demo: { type: Boolean, default: false },
});
partnerVisitSchema.index({ partner: 1, day: 1, via: 1, demo: 1 }, { unique: true });

export default mongoose.model('PartnerVisit', partnerVisitSchema);
