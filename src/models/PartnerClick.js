// src/models/PartnerClick.js — a visitor who opened a partner's link: one row per visitor, partner, source and day.
// `visitor` is a random number made in the browser the first time a partner's link is opened. No name, phone, address,
// IP or device is kept, and a row is deleted KEEP_DAYS after its last click.
import mongoose from 'mongoose';
import { DIRECT, SHARE_SOURCES } from '../constants/shareSources.js';

const KEEP_DAYS = 180;

const partnerClickSchema = new mongoose.Schema({
  visitor: { type: String, required: true },
  partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  /** Cairo day, 2026-12-22. */
  day: { type: String, required: true },
  via: { type: String, enum: [...SHARE_SOURCES, DIRECT], required: true },
  /** The latest click decides who the order belongs to (services/partners/attribution.js). */
  lastAt: { type: Date, required: true },
  cartAt: { type: Date, default: null },
  orderedAt: { type: Date, default: null },
});
partnerClickSchema.index({ visitor: 1, partner: 1, day: 1, via: 1 }, { unique: true });
partnerClickSchema.index({ visitor: 1, lastAt: -1 });
partnerClickSchema.index({ partner: 1, day: 1 });
partnerClickSchema.index({ lastAt: 1 }, { expireAfterSeconds: KEEP_DAYS * 24 * 60 * 60 });

export default mongoose.model('PartnerClick', partnerClickSchema);
