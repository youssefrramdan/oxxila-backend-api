// src/models/MediaFile.js
//
// A file on disk under PARTNER_MEDIA_DIR (never in the repo). `kind: 'content'` files form the
// partner library; screenshots, stories and problem photos are attachments of their owner.
// `kind: 'receipt'` is the proof of a withdrawal, shown only through that withdrawal.
// `kind: 'store'` files are the store's own media library and sit in a MediaFolder.
import mongoose from 'mongoose';

const { Schema } = mongoose;

const mediaFileSchema = new Schema(
  {
    kind: { type: String, enum: ['content', 'screenshot', 'story', 'problem', 'store', 'receipt'], required: true, index: true },
    folder: { type: Schema.Types.ObjectId, ref: 'MediaFolder', default: null, index: true },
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
    /** A still picture of a video, next to the file. */
    poster: { type: String, default: '' },
    /** H.265: recent iPhones record it and many browsers cannot play it. */
    hevc: { type: Boolean, default: false },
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
