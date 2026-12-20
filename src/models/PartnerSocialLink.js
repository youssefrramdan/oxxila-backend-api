// src/models/PartnerSocialLink.js
//
// Remembers which partner owns an Instagram username / Facebook author id Meta showed us.
import mongoose from 'mongoose';

const socialLinkSchema = new mongoose.Schema(
  {
    platform: { type: String, enum: ['instagram', 'facebook'], required: true },
    /** Lowercase username, or the Facebook author id. */
    key: { type: String, required: true, trim: true, lowercase: true },
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    at: { type: Date, default: Date.now },
  },
  { timestamps: false }
);
socialLinkSchema.index({ platform: 1, key: 1 }, { unique: true });

export default mongoose.model('PartnerSocialLink', socialLinkSchema);
