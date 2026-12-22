// src/models/PartnerNotification.js
//
// One line in a partner's bell. Only the event and its numbers are stored; the dashboard writes the
// sentence in the partner's language. Written through services/partners/notify.js.
import mongoose from 'mongoose';

const partnerNotificationSchema = new mongoose.Schema(
  {
    partner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, required: true, trim: true, maxlength: 40 },
    params: { type: mongoose.Schema.Types.Mixed, default: {} },
    readAt: { type: Date, default: null },
    /** Team messages: who sent it and the group send it belongs to. */
    sentBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    batch: { type: String, default: null, index: true },
    /** Sample row of src/scripts/partnerDemo.js. */
    demo: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

partnerNotificationSchema.index({ partner: 1, createdAt: -1 });
partnerNotificationSchema.index({ partner: 1, readAt: 1 });

const PartnerNotification = mongoose.model('PartnerNotification', partnerNotificationSchema);
export default PartnerNotification;
