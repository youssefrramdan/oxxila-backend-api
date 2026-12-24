// src/models/PartnerApplication.js
//
// A request to join the partner program. Sent with or without a store account; approving it turns
// the account into a partner, or opens one. Partners from before the hub never have one.
import mongoose from 'mongoose';

export const APPLICATION_STATUSES = ['pending', 'approved', 'rejected'];
export const APPLICATION_INTERESTS = ['ugc', 'affiliate', 'sales', 'design', 'medical', 'events', 'expansion'];
export const APPLICATION_FOLLOWERS = ['under5k', '5to20k', '20to100k', 'over100k'];

const text = (maxlength, extra = {}) => ({ type: String, trim: true, maxlength, default: '', ...extra });

const partnerApplicationSchema = new mongoose.Schema(
  {
    /** The store account, when they were signed in or already had one; filled on approval otherwise. */
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    name: text(60, { required: true }),
    /** As typed: this is where the answer goes. */
    email: text(160, { required: true, lowercase: true }),
    /** The form accounts are saved and looked up with (Gmail dots and +tags removed). */
    emailKey: text(160, { required: true, lowercase: true }),
    whatsapp: text(20, { required: true }),
    governorate: text(60),
    instagram: text(200),
    facebook: text(300),
    bestContent: text(500),
    /** Optional extras: how they want to work with us, and more about their audience. */
    interests: { type: [{ type: String, enum: APPLICATION_INTERESTS }], default: [] },
    area: text(80),
    tiktok: text(200),
    followers: { type: String, enum: ['', ...APPLICATION_FOLLOWERS], default: '' },
    contentType: text(200),
    ideas: text(1000),
    locale: { type: String, enum: ['ar', 'en'], default: 'ar' },
    /** The version of the program terms they accepted by applying, and when. null = from before versions were kept. */
    terms: { type: new mongoose.Schema({ version: String, acceptedAt: Date }, { _id: false }), default: null },
    status: { type: String, enum: APPLICATION_STATUSES, default: 'pending', index: true },
    rejectReason: text(400),
    /** Optional advice for next time, shown and emailed under the reason. */
    rejectTip: text(400),
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

partnerApplicationSchema.index({ emailKey: 1, createdAt: -1 });
// One open request per person.
partnerApplicationSchema.index(
  { emailKey: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' }, name: 'one_pending_per_email' }
);

const PartnerApplication = mongoose.model('PartnerApplication', partnerApplicationSchema);
export default PartnerApplication;
