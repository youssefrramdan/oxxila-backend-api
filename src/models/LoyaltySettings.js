// src/models/LoyaltySettings.js
import mongoose from 'mongoose';

/** Singleton: referral discount + how many points each event is worth (set in the dashboard). */
const partnerTierSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true, maxlength: 30 },
    nameAr: { type: String, required: true, trim: true, maxlength: 40 },
    nameEn: { type: String, required: true, trim: true, maxlength: 40 },
    /** Monthly delivered sales (EGP) needed to reach this tier. */
    minMonthlySales: { type: Number, required: true, min: 0 },
    commissionRate: { type: Number, required: true, min: 0, max: 100 },
    /** % off that friends get with this partner's code. */
    customerDiscount: { type: Number, required: true, min: 0, max: 100 },
  },
  { _id: false }
);

export const HUB_FEATURES = ['campaigns', 'challenges', 'pr', 'deliveries', 'levels'];
export const HUB_FEATURE_STATES = ['closed', 'pilot', 'all'];

/** Starting values until the owner changes them. `basic` equals the old flat 20%. */
export const DEFAULT_PARTNER_TIERS = [
  { key: 'basic', nameAr: 'أساسي', nameEn: 'Basic', minMonthlySales: 0, commissionRate: 20, customerDiscount: 10 },
  { key: 'silver', nameAr: 'فضي', nameEn: 'Silver', minMonthlySales: 5000, commissionRate: 22, customerDiscount: 10 },
  { key: 'gold', nameAr: 'دهبي', nameEn: 'Gold', minMonthlySales: 15000, commissionRate: 25, customerDiscount: 10 },
  { key: 'diamond', nameAr: 'ماسي', nameEn: 'Diamond', minMonthlySales: 40000, commissionRate: 30, customerDiscount: 15 },
];

const loyaltySettingsSchema = new mongoose.Schema(
  {
    singletonKey: { type: String, default: 'main', unique: true, immutable: true },
    enabled: { type: Boolean, default: true },
    /** Discount friends get with a customer's invite coupon. */
    referralDiscountType: { type: String, enum: ['percentage', 'fixed'], default: 'percentage' },
    referralDiscountValue: { type: Number, min: 0, default: 10 },
    referralMinOrder: { type: Number, min: 0, default: 0 },
    /** Points to the coupon owner when a NEW customer's first order uses the code. */
    firstOrderPoints: { type: Number, min: 0, default: 100 },
    /** Points to the owner when an existing customer uses the code. */
    repeatCustomerPoints: { type: Number, min: 0, default: 40 },
    /** Points to the owner when they use their own code. */
    selfUsePoints: { type: Number, min: 0, default: 20 },
    /** Points to every buyer on their own delivered order. */
    ownPurchasePoints: { type: Number, min: 0, default: 10 },
    /** Points on account creation. */
    signupBonusPoints: { type: Number, min: 0, default: 50 },
    // --- Certified partners ---
    /** Default commission (% of the order after discounts, shipping excluded). */
    partnerCommissionRate: { type: Number, min: 0, max: 100, default: 20 },
    partnerMinWithdrawal: { type: Number, min: 0, default: 500 },
    /** Pay commission when partners order with their own code. */
    partnerSelfCommission: { type: Boolean, default: false },
    /**
     * Limits of an order with a partner's code, in %. null = off. What each means: services/partners/caps.js.
     * The starting numbers leave a normal order of every level whole (diamond gives 40.5% away, 44.8% with a +5% boost
     * campaign) and stop at half the price when the code meets a big promotion like buy 2 get 1.
     */
    partnerCaps: {
      commission: { type: Number, min: 0, max: 100, default: 35 },
      discount: { type: Number, min: 0, max: 100, default: 40 },
      total: { type: Number, min: 0, max: 100, default: 50 },
      margin: { type: Number, min: 0, max: 100, default: 20 },
    },
    /** What one point costs the store, in EGP, for the partners' profit report; null = worked out from the rewards list. */
    partnerPointCost: { type: Number, min: 0, max: 100, default: null },
    /** Whose sale it is (services/partners/attribution.js): days a link counts for, and who wins against a code. */
    partnerAttribution: {
      windowDays: { type: Number, min: 0, max: 90, default: 30 },
      winner: { type: String, enum: ['code', 'link'], default: 'code' },
    },
    /** When an order or a partner is reported to the team (services/partners/risk.js); null = that rule is off. */
    partnerRisk: {
      hold: { type: Boolean, default: true },
      sameCustomerOrders: { type: Number, min: 2, max: 100, default: 3 },
      partnerOrders: { type: Number, min: 2, max: 100, default: 20 },
      burstHours: { type: Number, min: 1, max: 168, default: 24 },
      minOrders: { type: Number, min: 1, max: 1000, default: 10 },
      cancelRate: { type: Number, min: 0, max: 100, default: 30 },
      refuseRate: { type: Number, min: 0, max: 100, default: 25 },
      returnRate: { type: Number, min: 0, max: 100, default: 25 },
    },
    partnerTiers: { type: [partnerTierSchema], default: () => DEFAULT_PARTNER_TIERS },
    /** Days the team promises to transfer a withdrawal in. */
    partnerPayoutDays: { type: Number, min: 1, max: 30, default: 3 },
    /** Partners Hub switches. Everything ships off; the old program keeps working as it is. */
    partnersHub: {
      applicationsOpen: { type: Boolean, default: false },
      /** Days we promise an answer in, and days before a rejected person can apply again. */
      reviewDays: { type: Number, min: 1, max: 30, default: 3 },
      reapplyDays: { type: Number, min: 0, max: 365, default: 30 },
      portalEnabled: { type: Boolean, default: false },
      tiersEnabled: { type: Boolean, default: false },
      contentEnabled: { type: Boolean, default: false },
      prEnabled: { type: Boolean, default: false },
      /** See the new features before everyone else. */
      pilotPartners: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], default: [] },
      /** Programme-wide state of each dashboard tab: closed, pilot (pilotPartners only) or all. */
      features: {
        campaigns: { type: String, enum: HUB_FEATURE_STATES, default: 'closed' },
        challenges: { type: String, enum: HUB_FEATURE_STATES, default: 'all' },
        pr: { type: String, enum: HUB_FEATURE_STATES, default: 'closed' },
        deliveries: { type: String, enum: HUB_FEATURE_STATES, default: 'closed' },
        levels: { type: String, enum: HUB_FEATURE_STATES, default: 'all' },
      },
      /** What each kind of partner sees: `full` = content and sales, `sales` = sales only. */
      templates: {
        full: {
          campaigns: { type: Boolean, default: true },
          challenges: { type: Boolean, default: true },
          pr: { type: Boolean, default: true },
          deliveries: { type: Boolean, default: true },
          levels: { type: Boolean, default: true },
        },
        sales: {
          campaigns: { type: Boolean, default: false },
          challenges: { type: Boolean, default: false },
          pr: { type: Boolean, default: false },
          deliveries: { type: Boolean, default: false },
          levels: { type: Boolean, default: false },
        },
      },
      /** The template a new partner starts with. */
      defaultView: { type: String, enum: ['full', 'sales'], default: 'full' },
      /** The best video of the month (services/partners/contest.js). */
      contest: {
        enabled: { type: Boolean, default: false },
        prize: { type: Number, min: 1, max: 100000, default: 1000 },
        teamWeight: { type: Number, min: 0, max: 100, default: 60 },
        /** First and last day it runs (YYYY-MM-DD, Cairo): it starts and ends by itself. null = no limit on that side. */
        startDay: { type: String, match: /^\d{4}-\d{2}-\d{2}$/, default: null },
        endDay: { type: String, match: /^\d{4}-\d{2}-\d{2}$/, default: null },
      },
      /** What partners are told on their own (services/partners/automation.js). `since`: when it was last switched on. */
      automation: {
        welcome: {
          enabled: { type: Boolean, default: false },
          since: { type: Date, default: null },
          /** Days after joining for each message. */
          days: { type: [Number], default: () => [1, 3, 5] },
        },
        idle: {
          enabled: { type: Boolean, default: false },
          since: { type: Date, default: null },
          /** Days with no visit, sale or content before each nudge. */
          days: { type: [Number], default: () => [3, 7, 14] },
        },
        events: {
          firstSale: { type: Boolean, default: true },
          newSale: { type: Boolean, default: true },
          commissionReady: { type: Boolean, default: true },
          challengeClose: { type: Boolean, default: true },
        },
      },
      /** Phase 5: deliveries, content review, Meta and AI (docs/partners-hub/plans/phase5-api.md §1.5). */
      content: {
        meta: {
          enabled: { type: Boolean, default: false },
          igTags: { type: Boolean, default: false },
          fbMentions: { type: Boolean, default: false },
          stories: { type: Boolean, default: false },
          health: {
            ok: { type: Boolean, default: true },
            lastOkAt: { type: Date, default: null },
            lastError: { type: String, default: '' },
            lastErrorAt: { type: Date, default: null },
            lastSyncAt: { type: Date, default: null },
          },
        },
        /** Reads the numbers off a screenshot, only when the team asks. */
        ai: {
          enabled: { type: Boolean, default: true },
          provider: { type: String, default: 'gemini' },
          model: { type: String, trim: true, default: 'gemini-3.5-flash-lite' },
        },
        autoConfirmHours: { type: Number, min: 1, max: 240, default: 24 },
        reminderDays: { type: Number, min: 0, max: 30, default: 3 },
        extendDays: { type: Number, min: 1, max: 30, default: 7 },
        uploadReminderHour: { type: Number, min: 0, max: 23, default: 10 },
        storyReminderHours: { type: Number, min: 1, max: 23, default: 3 },
        limits: {
          videoMb: { type: Number, min: 1, max: 2000, default: 200 },
          imageMb: { type: Number, min: 1, max: 100, default: 15 },
          screenshotMb: { type: Number, min: 1, max: 100, default: 10 },
          minFreeGb: { type: Number, min: 0, max: 1000, default: 5 },
        },
      },
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

// One read of the settings serves every request for a few seconds. Each caller gets its own copy, so a caller
// that changes and saves it never touches what others read. Any write in this process clears the copy at once;
// another process (or a write from outside the app) is seen after SETTINGS_TTL_MS at most.
const SETTINGS_TTL_MS = 10_000;
let cached = null; // { doc, at } or { pending }

const loadSingleton = async (Model) => {
  const existing = await Model.findOne({ singletonKey: 'main' });
  if (existing) return existing;
  try {
    return await Model.create({ singletonKey: 'main' });
  } catch (error) {
    // Two first requests raced to create it — read the winner.
    if (error?.code === 11000) return Model.findOne({ singletonKey: 'main' });
    throw error;
  }
};

export const clearSettingsCache = () => {
  cached = null;
};

loyaltySettingsSchema.statics.getSingleton = async function getSingleton() {
  if (cached?.doc && Date.now() - cached.at < SETTINGS_TTL_MS) return cached.doc.$clone();
  if (!cached?.pending) {
    const entry = { pending: loadSingleton(this) };
    cached = entry;
    entry.pending.then(
      (doc) => {
        if (cached === entry) cached = { doc, at: Date.now() };
      },
      () => {
        if (cached === entry) cached = null;
      }
    );
  }
  return (await cached.pending).$clone();
};

for (const op of ['save', 'updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  loyaltySettingsSchema.post(op, clearSettingsCache);
}

const LoyaltySettings = mongoose.model('LoyaltySettings', loyaltySettingsSchema);
export default LoyaltySettings;
