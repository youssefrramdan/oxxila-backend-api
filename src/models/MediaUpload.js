// src/models/MediaUpload.js: an upload to the media library that has not finished. How much has
// arrived is the size of its part file on disk, so it is never kept here. When the upload is
// complete this record goes and a MediaFile with the same id takes its place.
import mongoose from 'mongoose';

const { Schema } = mongoose;

const mediaUploadSchema = new Schema(
  {
    /** Where it goes: a folder of the store's videos, or a partner's content. */
    folder: { type: Schema.Types.ObjectId, ref: 'MediaFolder', default: null },
    content: { type: Schema.Types.ObjectId, ref: 'PartnerContent', default: null },
    name: { type: String, required: true, maxlength: 200 },
    size: { type: Number, required: true },
    mime: { type: String, required: true },
    /** With the name and size, tells that the same file was picked again. */
    lastModified: { type: Number, default: 0 },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    durationSec: { type: Number, default: null },
    /** Sent by the team, or by the partner whose content it is. */
    source: { type: String, enum: ['admin_upload', 'partner_upload'], default: 'admin_upload' },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    /** Last time a piece arrived. Abandoned uploads are cleared by it. */
    lastPieceAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true }
);

export default mongoose.model('MediaUpload', mediaUploadSchema);
