// src/services/partners/statement.js
//
// كشف الحساب: every movement that changed what a partner can withdraw, in the order it happened, with the balance after
// it. The last balance is always the one `partnerBalance` gives. Money still on its way or inside the returns window is
// not in it yet: the page shows those totals next to it.
import CommissionTransaction from '../../models/CommissionTransaction.js';
import WithdrawalRequest from '../../models/WithdrawalRequest.js';
import { isDemoPartner } from './demo.js';
import { OPEN_WITHDRAWAL, partnerBalance } from './program.js';
import { oid, orderRef } from './shared.js';

const round = (value) => Math.round((Number(value) || 0) * 100) / 100;

export const STATEMENT_TYPES = ['order', 'challenge', 'campaign', 'bonus', 'deduction', 'reversal', 'withdrawal'];

/** Oldest first, each with `balance` after it (pure). */
export const withBalance = (movements) => {
  let balance = 0;
  return [...movements]
    .sort((a, b) => +a.at - +b.at || String(a._id).localeCompare(String(b._id)))
    .map((m) => {
      balance = round(balance + m.amount);
      return { ...m, balance };
    });
};

/** The part someone asked for (pure): opening and closing balance of the dates, the rows of the chosen type. */
export const sliceStatement = (rows, { from = null, to = null, type = null } = {}) => {
  const inside = rows.filter((r) => (!from || r.at >= from) && (!to || r.at < to));
  const before = from ? rows.filter((r) => r.at < from).at(-1)?.balance ?? 0 : 0;
  const shown = type ? inside.filter((r) => r.type === type) : inside;
  const sum = (list) => round(list.reduce((n, r) => n + r.amount, 0));
  return {
    opening: before,
    closing: inside.at(-1)?.balance ?? before,
    in: sum(shown.filter((r) => r.amount > 0)),
    out: sum(shown.filter((r) => r.amount < 0)),
    rows: shown,
  };
};

const movementsOf = async (partnerId) => {
  const partner = oid(partnerId);
  const [ledger, withdrawals] = await Promise.all([
    CommissionTransaction.find({ partner, status: 'available' })
      .populate({ path: 'award', select: 'challenge', populate: { path: 'challenge', select: 'nameAr nameEn' } })
      .populate('campaign', 'titleAr titleEn')
      .populate('reverses', 'kind order')
      .populate('createdBy', 'name')
      .lean(),
    WithdrawalRequest.find({ partner, status: { $in: [...OPEN_WITHDRAWAL, 'paid'] } }).lean(),
  ]);
  return [
    ...ledger.map((r) => ({
      _id: r._id,
      type: r.kind,
      at: r.availableAt ?? r.createdAt,
      amount: r.amount,
      orderId: r.demo ? null : r.order ?? null,
      orderRef: orderRef(r.order ?? r.demo?.order),
      reference: null,
      /** A reversal: the kind of the row it corrects. */
      of: r.reverses?.kind ?? null,
      title: r.award?.challenge ? { ar: r.award.challenge.nameAr, en: r.award.challenge.nameEn } : r.campaign ? { ar: r.campaign.titleAr, en: r.campaign.titleEn } : null,
      // Only what a person wrote: the system's own notes repeat the type.
      note: ['bonus', 'deduction'].includes(r.kind) ? r.note || '' : '',
      by: r.createdBy?.name ?? null,
      state: null,
    })),
    ...withdrawals.map((w) => ({
      _id: w._id, type: 'withdrawal', at: w.createdAt, amount: -w.amount, orderId: null, orderRef: null, reference: w.reference || null, of: null, title: null, note: '', by: null,
      state: { pending: 'requested', approved: 'approved', paid: 'paid' }[w.status],
    })),
  ];
};

/** One partner's statement, newest first. `limit` null = everything (Excel). `by` (who adjusted) is for the team only. */
export const buildStatement = async (partnerId, { from = null, to = null, type = null, page = 1, limit = 30, team = false } = {}) => {
  // The balance first: it releases what finished its returns window, so both read the same rows.
  const balance = await partnerBalance(partnerId);
  const { rows, ...totals } = sliceStatement(withBalance(await movementsOf(partnerId)), { from, to, type });
  const list = rows.reverse();
  const shown = limit ? list.slice((page - 1) * limit, page * limit) : list;
  return {
    demo: await isDemoPartner(partnerId),
    balance: { available: balance.available, onTheWay: balance.pending, holding: balance.holding },
    ...totals,
    rows: team ? shown : shown.map(({ by: _by, ...row }) => row),
    page,
    limit,
    total: list.length,
    pages: limit ? Math.max(1, Math.ceil(list.length / limit)) : 1,
  };
};
