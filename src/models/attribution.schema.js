// src/models/attribution.schema.js — which partner an order belongs to and why. Worked out once, when it is placed.
import mongoose from 'mongoose';

export const ATTRIBUTION_REASONS = ['code', 'code_and_link', 'code_over_link', 'link', 'link_over_code', 'link_expired'];

const ref = { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null };

export const attributionSchema = new mongoose.Schema(
  {
    /** Who gets the commission; null when the link was too old. The code's owner keeps `couponOwner` (loyalty points). */
    partner: ref,
    reason: { type: String, enum: ATTRIBUTION_REASONS, required: true },
    codePartner: ref,
    linkPartner: ref,
    /** The partner bought it themselves. */
    self: { type: Boolean, default: false },
    /** Where the winner's link was shared; null = direct, or no link. */
    via: { type: String, default: null },
    clickAt: { type: Date, default: null },
    click: { type: mongoose.Schema.Types.ObjectId, ref: 'PartnerClick', default: null },
    /** The setting on that day. */
    windowDays: { type: Number, default: null },
  },
  { _id: false }
);
