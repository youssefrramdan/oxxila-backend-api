// src/models/User.js
import { Schema, model } from 'mongoose';
import bcrypt from 'bcryptjs';
import { normalizePhone } from '../utils/phoneNumber.js';

const userSchema = new Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      minlength: 2,
      maxlength: 60,
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    password: {
      type: String,
      minlength: 8,
      select: false,
    },
    role: {
      type: String,
      enum: ['user', 'admin'],
      default: 'user',
    },
    /** RBAC role for admins — required when role === 'admin'. */
    adminRole: {
      type: Schema.Types.ObjectId,
      ref: 'AdminRole',
      default: null,
      index: true,
    },
    // Display title for admins only (free text for dashboard badge)
    adminTitle: {
      type: String,
      trim: true,
      maxlength: 80,
      default: null,
    },
    authProvider: {
      type: String,
      enum: ['local', 'google', 'facebook'],
      default: 'local',
    },
    googleId: { type: String, unique: true, sparse: true, select: false },
    facebookId: { type: String, unique: true, sparse: true, select: false },
    avatar: { type: String, default: '' },
    // Cloudinary public_id for the current avatar. Kept server-side only so
    // we can destroy the old asset when the user uploads a new one.
    avatarPublicId: { type: String, default: '', select: false },
    active: { type: Boolean, default: true },
    storeCreditBalance: { type: Number, default: 0, min: 0 },

    // --- Loyalty / referral ---
    /** Personal invite code (same as the referral coupon code). */
    referralCode: { type: String, uppercase: true, trim: true, unique: true, sparse: true },
    referralCoupon: { type: Schema.Types.ObjectId, ref: 'Coupon', default: null },
    /** Who invited this customer (set when they sign up through an invite link). */
    referredBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    /** Confirmed, spendable points (pending points live in PointsTransaction). */
    pointsBalance: { type: Number, default: 0, min: 0 },
    onboarding: {
      rewardsTourSeenAt: { type: Date, default: null },
    },

    // --- Certified partner (commission on orders placed with their code) ---
    /** Not a partner: the % off their own invite code gives. null = the shared invite discount. */
    codeDiscount: { type: Number, min: 0, max: 100, default: null },
    partner: {
      type: new Schema(
        {
          isPartner: { type: Boolean, default: false, index: true },
          since: { type: Date, default: null },
          /** Partners Hub. null = never a partner. Kept in step with isPartner (active ↔ true). */
          status: { type: String, enum: ['pending', 'active', 'suspended', null], default: null },
          type: { type: String, enum: ['individual', 'business'], default: 'individual' },
          /** Key of a row in LoyaltySettings.partnerTiers. Only counts when tiers are switched on. */
          tier: { type: String, trim: true, maxlength: 30, default: 'basic' },
          /** legacy = was a partner before the hub; application = applied; admin = added by hand. */
          source: { type: String, enum: ['legacy', 'application', 'admin', null], default: null },
          /** First time the partner opened the new portal. */
          portalActivatedAt: { type: Date, default: null },
          /** Last time the dashboard link was emailed. */
          portalInvitedAt: { type: Date, default: null },
          /** What the dashboard shows: everything, or only code, challenges and money. */
          view: { type: String, enum: ['full', 'sales'], default: 'full' },
          /** Where program emails go, when the account's own address does not work. Set by the partner or the team. */
          contactEmail: { type: String, trim: true, lowercase: true, maxlength: 160, default: '' },
          /** Language of their emails. */
          locale: { type: String, enum: ['ar', 'en'], default: 'ar' },
          /** Levels: the level before the last change, when it changed, and when it is next reviewed. */
          tierFrom: { type: String, trim: true, maxlength: 30, default: null },
          tierSince: { type: Date, default: null },
          /** The level is kept until this moment; then the previous month decides if it stays. */
          tierKeptUntil: { type: Date, default: null },
          /** The `tierKeptUntil` the one-week warning was already sent for. */
          tierWarnedFor: { type: Date, default: null },
          /** The partner closed the "you moved up" dialog at this time. */
          tierSeenAt: { type: Date, default: null },
          /** The partner closed the "you won" dialog of challenges at this time. */
          challengeSeenAt: { type: Date, default: null },
          /** The last change of the terms they were told about. A notice only: what they accepted is on their application. */
          termsNotice: { type: new Schema({ version: String, sentAt: Date }, { _id: false }), default: null },
          /** The dashboard tours they finished or skipped (constants/partnerTours.js). */
          toursSeen: { type: [String], default: () => [] },
          /** Stopped by the team: the code gives no commission, the money stays withdrawable. */
          suspendedAt: { type: Date, default: null },
          suspendReason: { type: String, trim: true, maxlength: 300, default: '' },
          /** Per-tab choice that beats the template: { campaigns: true, levels: false, … }. */
          tabs: { type: Schema.Types.Mixed, default: () => ({}) },
          /** Their own links, edited from "حسابي" (the application's links are the fallback). */
          instagram: { type: String, trim: true, maxlength: 200, default: '' },
          facebook: { type: String, trim: true, maxlength: 300, default: '' },
          tiktok: { type: String, trim: true, maxlength: 200, default: '' },
          /** Meta gives the views of their Instagram posts (a professional account). null = not checked. */
          metaViews: { type: Boolean, default: null },
          /** Optional emails the partner can switch off. Money, deadlines and a stopped code always email. */
          emailPrefs: {
            type: new Schema({ campaigns: { type: Boolean, default: true }, challenges: { type: Boolean, default: true }, tips: { type: Boolean, default: true } }, { _id: false }),
            default: () => ({}),
          },
          /** Which automatic messages they already got (services/partners/automation.js). */
          automation: {
            type: new Schema(
              {
                welcomeStep: { type: Number, default: 0 },
                welcomeAt: { type: Date, default: null },
                /** The last day something happened, and how many nudges were sent since. */
                idleFrom: { type: String, default: null },
                idleStep: { type: Number, default: 0 },
                firstSaleAt: { type: Date, default: null },
              },
              { _id: false }
            ),
            default: undefined,
          },
          /** Where PR products are sent (one address, reused). */
          prAddress: {
            type: new Schema(
              {
                governorateId: { type: Schema.Types.ObjectId, ref: 'Governorate' },
                governorateName: { type: String, trim: true, default: '' },
                districtId: { type: Schema.Types.ObjectId, ref: 'District', default: null },
                districtName: { type: String, trim: true, default: '' },
                addressLine: { type: String, trim: true, default: '' },
                phone: { type: String, trim: true, default: '' },
                isOther: { type: Boolean, default: false },
              },
              { _id: false }
            ),
            default: null,
          },
          prAddressAt: { type: Date, default: null },
          /** "Remind me" when the next campaign / PR batch opens. Cleared after the notice goes out. */
          remind: {
            type: new Schema({ campaigns: { type: Date, default: null }, batch: { type: Date, default: null } }, { _id: false }),
            default: () => ({}),
          },
          /**
           * How their rate is worked out (program.js planRate): level = the level's rate; bonus = the level's
           * rate + `rateBonus`; fixed = always `commissionRate`. null = set before the modes existed: the
           * higher of the level's rate and `commissionRate`.
           */
          rateMode: { type: String, enum: ['level', 'bonus', 'fixed', null], default: null },
          rateBonus: { type: Number, min: 0, max: 100, default: null },
          commissionRate: { type: Number, min: 0, max: 100, default: null },
          /** null = the normal invite discount; a number = this partner's code gives this % off. */
          discountValue: { type: Number, min: 0, max: 100, default: null },
          notes: { type: String, trim: true, maxlength: 1000, default: '' },
          /** Global challenges this partner should not see. */
          hiddenChallenges: { type: [{ type: Schema.Types.ObjectId, ref: 'PartnerChallenge' }], default: [] },
          /** Where the partner wants to be paid (added by the partner, viewed by the admin). */
          payoutMethods: {
            type: [
              new Schema({
                type: { type: String, enum: ['wallet', 'instapay', 'bank'], required: true },
                /** wallet: phone; instapay: handle or phone; bank: account / IBAN. */
                account: { type: String, trim: true, maxlength: 60, required: true },
                holderName: { type: String, trim: true, maxlength: 100, default: '' },
                bankName: { type: String, trim: true, maxlength: 100, default: '' },
                provider: { type: String, trim: true, maxlength: 60, default: '' },
                addedAt: { type: Date, default: Date.now },
              }),
            ],
            default: [],
          },
        },
        { _id: false }
      ),
      default: () => ({}),
    },

    // Saved in one canonical form (+20 15… / 0020… / 15… → 015…) so the same number is never
    // listed twice next to the normalised `phones` list.
    phone: {
      type: String,
      trim: true,
      maxlength: 30,
      default: '',
      set: (value) => normalizePhone(value) || String(value ?? '').trim(),
    },

    // Every phone the customer has used (orders, addresses, profile), normalised and de-duplicated
    // (see utils/userPhones.js) so the team always has a number to call.
    phones: { type: [{ type: String, trim: true, maxlength: 20 }], default: [] },

    // Last time a logged-in customer used the site (auth middleware, at most every 5 minutes).
    lastActiveAt: { type: Date, default: null },

    // Each item gets its own _id (default) for checkout address selection.
    addresses: {
      type: [
        {
          label: { type: String, trim: true, maxlength: 50, default: '' },
          governorate: {
            id: {
              type: Schema.Types.ObjectId,
              ref: 'Governorate',
              required: [true, 'Governorate is required'],
            },
            name: {
              type: String,
              required: [true, 'Governorate name is required'],
              trim: true,
            },
          },
          district: {
            type: new Schema(
              {
                id: { type: Schema.Types.ObjectId, ref: 'District' },
                name: { type: String, trim: true },
              },
              { _id: false }
            ),
            default: null,
          },
          addressLine: {
            type: String,
            required: [true, 'Address line is required'],
            trim: true,
            maxlength: 500,
          },
          // Delivery contact for THIS address (a gift or office may differ from the account phone).
          phone: { type: String, trim: true, maxlength: 30, default: '' },
          isOther: { type: Boolean, default: false },
          isDefault: { type: Boolean, default: false },
        },
      ],
      default: [],
    },

    // Password management
    passwordChangedAt: Date,
    passwordResetToken: { type: String, select: false },
    passwordResetExpires: { type: Date, select: false },

    browsingHistory: {
      type: [
        {
          product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
          category: { type: Schema.Types.ObjectId, ref: 'Category', required: true },
          viewedAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
      select: false,
    },
  },
  { timestamps: true }
);

// Hash the password whenever it changes. Skip for OAuth-only accounts (no password set).
userSchema.pre('save', async function () {
  if (!this.isModified('password') || !this.password) return;
  this.password = await bcrypt.hash(this.password, 12);
  if (!this.isNew) this.passwordChangedAt = Date.now() - 1000;
});

userSchema.methods.comparePassword = async function (candidate) {
  // Google / Facebook accounts have no password.
  if (!this.password) return false;
  return bcrypt.compare(candidate, this.password);
};

// Returns true if the user changed password after the JWT was issued.
userSchema.methods.changedPasswordAfter = function (jwtIat) {
  if (!this.passwordChangedAt) return false;
  const changedTs = Math.floor(this.passwordChangedAt.getTime() / 1000);
  return jwtIat < changedTs;
};

// Never leak sensitive fields when serializing to JSON.
userSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.password;
    delete ret.passwordResetToken;
    delete ret.passwordResetExpires;
    delete ret.avatarPublicId;
    delete ret.__v;
    return ret;
  },
});

userSchema.index({ role: 1, createdAt: -1 });
userSchema.index({ role: 1, active: 1 });

export default model('User', userSchema);
