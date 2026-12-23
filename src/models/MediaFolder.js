// src/models/MediaFolder.js: a folder of the store's media library. The files are MediaFile
// records with `kind: 'store'`; on disk they sit with the partner files (partners/content/storage.js).
import mongoose from 'mongoose';

const mediaFolderSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 80 },
    /** The product whose dashboard page made this folder; its uploads land here. */
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

mediaFolderSchema.index({ name: 1 }, { unique: true });

export default mongoose.model('MediaFolder', mediaFolderSchema);
