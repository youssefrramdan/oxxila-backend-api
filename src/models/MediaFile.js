// src/models/MediaFile.js
//
// A file on disk under PARTNER_MEDIA_DIR (never in the repo). `kind: 'content'` files form the
// library; screenshots, stories and problem photos are attachments of their owner.
import mongoose from 'mongoose';

const { Schema } = mongoose;

const mediaFileSchema = new Schema(
  {
    kind: { type: String, enum: ['content', 'screenshot', 'story', 'problem'], required: true, index: true },
    content: { type: Schema.Types.ObjectId, ref: 'PartnerContent', default: null, index: true },
    partner: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    task: {
      type: new Schema({ kind: { type: String, default: 'none' }, ref: { type: Schema.Types.ObjectId, default: null } }, { _id: false }),
      default: () => ({ kind: 'none' }),
    },
    originalName: { type: String, default: '' },
    mime: { type: String, required: true },
    size: { type: Number, default: 0 },
    path: { type: String, required: true },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    durationSec: { type: Number, default: null },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    source: { type: String, enum: ['admin_upload', 'partner_upload', 'meta_download'], required: true },
    adsOk: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export default mongoose.model('MediaFile', mediaFileSchema);
