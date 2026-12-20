// src/services/partners/payouts.js — how a partner's payout method is shown.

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
