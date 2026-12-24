// src/services/partners/payouts.js — how a partner's payout method is shown.

/** A transfer number as it is compared: letters and digits only, so "FT 123-45" and "ft12345" are one transfer. */
export const referenceKeyOf = (reference) => String(reference ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// A new payout method works right away (the 24-hour wait was dropped).
export const NEW_METHOD_WAIT_MS = 0;

export const methodView = (m) => ({
  _id: m._id,
  type: m.type,
  account: m.account,
  holderName: m.holderName,
  bankName: m.bankName,
  provider: m.provider,
  addedAt: m.addedAt,
  usableAt: new Date(+new Date(m.addedAt) + NEW_METHOD_WAIT_MS),
});
