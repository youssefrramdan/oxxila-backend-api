// src/models/PartnerContent.js
//
// One post / reel / story from any source (partner link, team, Meta). Phase 5, plans/phase5-api.md §1.1.
import mongoose from 'mongoose';
import MediaFile from './MediaFile.js';

const { Schema } = mongoose;

export const STAT_KEYS = ['views', 'reach', 'likes', 'comments', 'shares', 'saves', 'replies', 'linkClicks'];
export const CONTENT_STATUSES = ['owner_unknown', 'awaiting_partner', 'in_review', 'changes', 'approved', 'rejected', 'gone'];
/** Why a partner sends no file: they deleted it, the story is over, something else (with a note). */
export const NO_FILE_REASONS = ['deleted', 'vanished', 'other'];
export const CONTENT_SOURCES = ['partner_link', 'admin', 'meta_ig_tag', 'meta_fb_mention', 'meta_story'];

const statsShape = (type, def) => Object.fromEntries(STAT_KEYS.map((k) => [k, { type, default: def }]));

const contentSchema = new Schema(
  {
    partner: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    platform: { type: String, enum: ['instagram', 'facebook', 'tiktok', 'other'], required: true },
    format: { type: String, enum: ['reel', 'post', 'story'], required: true },
    url: { type: String, default: null },
    externalId: { type: String, default: null },
    /** The id Meta uses for this media (not the shortcode in the link). */
    metaId: { type: String, default: null },
    source: { type: String, enum: CONTENT_SOURCES, required: true },
    authorHandle: { type: String, default: null },
    postedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
    caption: { type: String, maxlength: 2200, default: '' },
    /** One screen of the numbers (how it was sent before `statShots`). */
    screenshot: { type: Schema.Types.ObjectId, ref: 'MediaFile', default: null },
    /** The screens of the numbers: they often take more than one. */
    statShots: { type: [{ type: Schema.Types.ObjectId, ref: 'MediaFile' }], default: [] },
    /** A picture of the post itself, from the partner or from Meta. */
    postShot: { type: Schema.Types.ObjectId, ref: 'MediaFile', default: null },
    storyFile: { type: Schema.Types.ObjectId, ref: 'MediaFile', default: null },
    stats: { type: new Schema(statsShape(Number, null), { _id: false }), default: () => ({}) },
    statsSource: { type: new Schema(statsShape(String, null), { _id: false }), default: () => ({}) },
    statsAt: { type: Date, default: null },
    ai: {
      type: new Schema(
        {
          status: { type: String, enum: ['off', 'queued', 'done', 'failed'], default: 'off' },
          readAt: { type: Date, default: null },
          unclear: { type: [String], default: [] },
          error: { type: String, default: '' },
          /** Why the last read failed (AI_REASONS in services/partners/content/ai.js). */
          reason: { type: String, default: null },
          /** The numbers it read. They count only after the team takes them. */
          proposed: { type: Schema.Types.Mixed, default: null },
          tries: { type: Number, default: 0 },
          queuedAt: { type: Date, default: null },
        },
        { _id: false }
      ),
      default: () => ({}),
    },
    task: {
      type: new Schema(
        {
          kind: { type: String, enum: ['campaign', 'batch', 'none'], default: 'none' },
          ref: { type: Schema.Types.ObjectId, default: null },
          item: { type: Schema.Types.ObjectId, default: null },
        },
        { _id: false }
      ),
      default: () => ({ kind: 'none' }),
    },
    match: { type: String, enum: ['none', 'suggested', 'confirmed', 'auto'], default: 'none' },
    status: { type: String, enum: CONTENT_STATUSES, required: true, index: true },
    review: {
      type: new Schema({ by: { type: Schema.Types.ObjectId, ref: 'User', default: null }, at: { type: Date, default: null }, note: { type: String, default: '' } }, { _id: false }),
      default: () => ({}),
    },
    history: {
      type: [new Schema({ status: String, at: Date, by: { type: Schema.Types.ObjectId, ref: 'User', default: null }, note: { type: String, default: '' } }, { _id: false })],
      default: [],
    },
    /** The products it is about. null = those of its task. */
    products: { type: [{ type: Schema.Types.ObjectId, ref: 'Product' }], default: null },
    /** The team's rating for the monthly contest (services/partners/contest.js). */
    rating: { type: new Schema({ stars: { type: Number, min: 1, max: 5 }, by: { type: Schema.Types.ObjectId, ref: 'User' }, at: Date }, { _id: false }), default: null },
    file: {
      type: new Schema(
        {
          state: { type: String, enum: ['none', 'task', 'saved', 'not_needed'], default: 'none' },
          mediaFile: { type: Schema.Types.ObjectId, ref: 'MediaFile', default: null },
          taskAt: { type: Date, default: null },
          notNeededBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          /** What the team saw when they watched it: no platform mark on it, or one. */
          mark: { type: String, enum: ['clean', 'watermark', null], default: null },
          /** The partner was asked for the original file, and did not send it yet. */
          askedAt: { type: Date, default: null },
          /** The team member who said they will save this file. */
          claimedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          claimedAt: { type: Date, default: null },
          /** The partner said the video follows the delivery; cleared when it arrives. */
          expectedAt: { type: Date, default: null },
          /** The partner no longer has it: why. The team brings it instead. */
          noFile: { type: new Schema({ reason: { type: String, enum: NO_FILE_REASONS }, note: { type: String, default: '' }, at: { type: Date, default: Date.now } }, { _id: false }), default: null },
        },
        { _id: false }
      ),
      default: () => ({}),
    },
    gone: {
      type: new Schema({ at: Date, lastStats: Schema.Types.Mixed, prev: String }, { _id: false }),
      default: null,
    },
    late: { type: Boolean, default: false },
    /** Owner not known: the partner whose referral code appears in the message (Facebook), shown as a hint. */
    suggestion: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    mediaUrl: { type: String, default: null },
    thumbUrl: { type: String, default: null },
    metaCheckedAt: { type: Date, default: null },
    /** What the last look at the account said: ok, personal, no_handle, not_found. */
    metaLook: { type: String, default: null },
    /** Meta lists it among the posts that tag us (a partner's own link too). */
    tagSeen: { type: Boolean, default: false },
    /** Meta does not show the post any more. A person decides if it is really gone. */
    missingAt: { type: Date, default: null },
    /** The team was told this approved story is about to vanish and has no file yet. */
    vanishRemindedAt: { type: Date, default: null },
    /** Sample row of src/scripts/partnerDemo.js. */
    demo: { type: Boolean, default: false },
  },
  { timestamps: true }
);

contentSchema.index({ url: 1 }, { unique: true, partialFilterExpression: { url: { $type: 'string' } } });
contentSchema.index({ platform: 1, externalId: 1 }, { unique: true, partialFilterExpression: { externalId: { $type: 'string' } } });
contentSchema.index({ status: 1, createdAt: 1 });
contentSchema.index({ 'task.item': 1 });
contentSchema.index({ 'file.state': 1 });

// Its files stand in the library under its partner and task, so they move with it.
contentSchema.pre('save', function () {
  this.$locals.moved = this.isNew ? [] : ['partner', 'task'].filter((key) => this.isModified(key));
});
contentSchema.post('save', async function (c) {
  const { moved } = c.$locals;
  if (!moved?.length) return;
  c.$locals.moved = [];
  const task = c.task?.kind && c.task.kind !== 'none' ? { kind: c.task.kind, ref: c.task.ref } : { kind: 'none', ref: null };
  await MediaFile.updateMany({ content: c._id }, { $set: { ...(moved.includes('partner') && { partner: c.partner }), ...(moved.includes('task') && { task }) } });
});

const PartnerContent = mongoose.model('PartnerContent', contentSchema);
export default PartnerContent;
