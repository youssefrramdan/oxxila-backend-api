// src/models/TopBarSettings.js
import mongoose from 'mongoose';

/** Singleton: storefront top bar on/off, rotation speed and whether shoppers can close it. */
const topBarSettingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'main', unique: true },
    enabled: { type: Boolean, default: true },
    rotateSeconds: { type: Number, min: 3, max: 20, default: 6 },
    dismissible: { type: Boolean, default: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

const TopBarSettings = mongoose.model('TopBarSettings', topBarSettingsSchema);
export default TopBarSettings;
