// src/services/partners/terms.js — a partner's rate, discount, view and notes, and becoming or leaving a partner.
import Coupon from '../../models/Coupon.js';
import User from '../../models/User.js';
import { ensureReferralCoupon } from '../../utils/loyalty.js';
import { applyPartnerDiscount, getPartnerSettings, isPartner } from './program.js';

/** A partner's terms as the activity log compares them. */
export const termsView = (user) => {
  const p = user?.partner ?? {};
  return {
    isPartner: Boolean(p.isPartner),
    level: p.tier || 'basic',
    rateMode: p.rateMode ?? null,
    rateBonus: p.rateBonus ?? null,
    commissionRate: p.commissionRate ?? null,
    customerDiscount: p.discountValue ?? null,
    notes: p.notes ?? '',
  };
};

/** Write a partner's terms and keep their status, code and code discount in step. */
export async function savePartnerTerms(user, next, { source = 'admin' } = {}) {
  const wasPartner = isPartner(user);
  user.partner = user.partner ?? {};
  if (next.isPartner !== undefined) {
    user.partner.isPartner = Boolean(next.isPartner);
    if (next.isPartner && !wasPartner) {
      user.partner.since = new Date();
      user.partner.source = user.partner.source ?? source;
    }
    if (next.isPartner) {
      user.partner.status = 'active';
      user.partner.suspendedAt = null;
      user.partner.suspendReason = '';
    } else if (wasPartner) user.partner.status = 'suspended';
  }
  if (next.rateMode) {
    // One number per mode; the other is cleared, so a later switch never brings an old number back.
    user.partner.rateMode = next.rateMode;
    user.partner.rateBonus = next.rateMode === 'bonus' ? Number(next.rateBonus) : null;
    user.partner.commissionRate = next.rateMode === 'fixed' ? Number(next.commissionRate) : null;
  } else if (next.commissionRate !== undefined) user.partner.commissionRate = next.commissionRate === null ? null : Number(next.commissionRate);
  if (next.discountValue !== undefined) user.partner.discountValue = next.discountValue === null ? null : Number(next.discountValue);
  if (next.notes !== undefined) user.partner.notes = String(next.notes);
  if (next.tier !== undefined) user.partner.tier = next.tier;
  if (next.view !== undefined) user.partner.view = next.view;
  if (next.locale !== undefined) user.partner.locale = next.locale;
  await user.save();
  await ensureReferralCoupon(user);
  if (next.isPartner) await Coupon.updateOne({ _id: user.referralCoupon }, { $set: { isActive: true } });
  const fresh = await User.findById(user._id).select('partner referralCoupon codeDiscount').lean();
  await applyPartnerDiscount(fresh, await getPartnerSettings());
}
