// src/controllers/partners/money.controller.js
//
// Payout methods, program settings, a partner's terms and adjustments, withdrawals, and the report.
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import ChallengeAward from '../../models/ChallengeAward.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import Order from '../../models/Order.js';
import User from '../../models/User.js';
import WithdrawalRequest from '../../models/WithdrawalRequest.js';
import { notifyWithdrawalUpdated, notifyPayoutMethodAdded } from '../../services/partners/emails.js';
import { demoPartnerIds, isDemoPartner, realPartners } from '../../services/partners/demo.js';
import { buildPartnersWorkbook, buildStatementWorkbook } from '../../services/partners/excel.js';
import { LIVE_SALE, NET_BASE, addRow, standing } from '../../services/partners/ledger.js';
import { notifyPartner } from '../../services/partners/notify.js';
import { methodView } from '../../services/partners/payouts.js';
import { canSeePartnerMoney } from '../../services/partners/permissions.js';
import { OPEN_WITHDRAWAL, baseRateFor, cairoMidnight, getPartnerSettings, isPartner, partnerBalance, roundMoney } from '../../services/partners/program.js';
import { stepOf } from '../../services/partners/prizes.js';
import { DAY, oid, pick } from '../../services/partners/shared.js';
import { STATEMENT_TYPES, buildStatement } from '../../services/partners/statement.js';
import { savePartnerTerms, termsView } from '../../services/partners/terms.js';
import { diffFields, recordAdminActivity, saveAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';
import { resolveReportDateRange, formatReportPeriodIso } from '../../utils/reportDateRange.js';



// Commission is available once the order's returns window ends (services/partners/ledger.js); the withdrawal
// email comes from PARTNER_WITHDRAWAL_EMAIL in .env, not from these settings.
const SETTINGS_FIELDS = ['partnerCommissionRate', 'partnerMinWithdrawal', 'partnerSelfCommission', 'partnerPayoutDays'];


const publicSettings = (s) => ({
  partnerCommissionRate: s.partnerCommissionRate,
  partnerMinWithdrawal: s.partnerMinWithdrawal,
  partnerSelfCommission: s.partnerSelfCommission,
  referralDiscountType: s.referralDiscountType,
  referralDiscountValue: s.referralDiscountValue,
  partnerPayoutDays: s.partnerPayoutDays ?? 3,
  applicationsOpen: Boolean(s.partnersHub?.applicationsOpen),
  reviewDays: s.partnersHub?.reviewDays ?? 3,
  reapplyDays: s.partnersHub?.reapplyDays ?? 30,
});

const requirePartner = async (req) => {
  const user = await User.findById(req.user._id).select('name email partner referralCode referralCoupon');
  if (!isPartner(user)) throw new ApiError('This account is not a certified partner', 403);
  return user;
};

// ── Partner (/me) ──

/** @route POST /api/v1/partners/me/payout-methods */
export const addPayoutMethod = asyncHandler(async (req, res) => {
  const user = await requirePartner(req);
  if ((user.partner.payoutMethods ?? []).length >= 5) throw new ApiError('You can save up to 5 payout methods', 400);
  const method = pick(req.body, ['type', 'account', 'holderName', 'bankName', 'provider']);
  user.partner.payoutMethods.push({ ...method, addedAt: new Date() });
  await user.save();
  void notifyPayoutMethodAdded({ user, method });
  const saved = user.partner.payoutMethods.at(-1);
  sendResponse(res, { statusCode: 201, message: 'Payout method added', data: methodView(saved) });
});

/** @route DELETE /api/v1/partners/me/payout-methods/:methodId */
export const removePayoutMethod = asyncHandler(async (req, res) => {
  const user = await requirePartner(req);
  const before = user.partner.payoutMethods.length;
  user.partner.payoutMethods = user.partner.payoutMethods.filter((m) => String(m._id) !== req.params.methodId);
  if (user.partner.payoutMethods.length === before) throw new ApiError('Payout method not found', 404);
  await user.save();
  sendResponse(res, { message: 'Payout method removed', data: null });
});

/** @route DELETE /api/v1/partners/me/withdrawals/:id — cancel while still pending. */
export const cancelMyWithdrawal = asyncHandler(async (req, res) => {
  const request = await WithdrawalRequest.findOneAndDelete({ _id: req.params.id, partner: req.user._id, status: 'pending' });
  if (!request) throw new ApiError('Only a pending request can be cancelled', 400);
  sendResponse(res, { message: 'Withdrawal cancelled', data: null });
});

// ── Admin: settings ──

export const getSettings = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Partner settings', data: publicSettings(await getPartnerSettings()) });
});

export const updateSettings = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const before = publicSettings(settings);
  settings.set({ ...pick(req.body, SETTINGS_FIELDS), updatedBy: req.user._id });
  if (req.body.applicationsOpen !== undefined) settings.set('partnersHub.applicationsOpen', req.body.applicationsOpen);
  if (req.body.reviewDays !== undefined) settings.set('partnersHub.reviewDays', req.body.reviewDays);
  if (req.body.reapplyDays !== undefined) settings.set('partnersHub.reapplyDays', req.body.reapplyDays);
  await settings.save();
  await saveAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'settings',
    resourceId: settings._id,
    resourceLabel: 'Partner settings',
    summary: 'Updated certified partner settings',
    changes: diffFields(before, publicSettings(settings)),
  });
  sendResponse(res, { message: 'Partner settings saved', data: publicSettings(settings) });
});

// ── Admin: partners ──

/** @route GET /api/v1/partners/users/:id — the short partner block on the customer drawer. */
export const getPartnerSummary = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select('partner referralCode').lean();
  if (!user) throw new ApiError('User not found', 404);
  const active = isPartner(user);
  const suspended = !active && user.partner?.status === 'suspended';
  if (!active && !suspended) return sendResponse(res, { message: 'Partner', data: { isPartner: false, suspended: false } });
  const [settings, [totals], balance] = await Promise.all([
    getPartnerSettings(),
    CommissionTransaction.aggregate([
      { $match: { ...LIVE_SALE, partner: user._id } },
      { $group: { _id: null, orders: { $sum: 1 }, sales: { $sum: NET_BASE } } },
    ]),
    canSeePartnerMoney(req) ? partnerBalance(user._id) : null,
  ]);
  sendResponse(res, {
    message: 'Partner',
    data: {
      isPartner: active,
      suspended,
      since: user.partner.since ?? null,
      code: user.referralCode ?? '',
      rate: baseRateFor(user, settings),
      orders: totals?.orders ?? 0,
      sales: roundMoney(totals?.sales ?? 0),
      ...(balance ? { available: balance.available } : {}),
    },
  });
});

/** @route PUT /api/v1/partners/users/:id { rateMode, rateBonus | commissionRate, discountValue, notes, tier } */
export const updatePartner = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select('name email role partner referralCode referralCoupon');
  if (!user) throw new ApiError('User not found', 404);
  if (user.role !== 'user') throw new ApiError('Only customer accounts can be partners', 400);
  const wantsTier = req.body.tier !== undefined && req.body.tier !== null && req.body.tier !== '';
  if (wantsTier) {
    const keys = ((await getPartnerSettings()).partnerTiers ?? []).map((t) => t.key);
    if (!keys.includes(String(req.body.tier))) throw new ApiError('Unknown level', 400);
  }
  const before = termsView(user);
  await savePartnerTerms(user, pick(req.body, ['rateMode', 'rateBonus', 'commissionRate', 'discountValue', 'notes']));
  if (wantsTier) {
    if (!isPartner(user)) throw new ApiError('Levels apply to active partners only', 400);
    const { setTierByHand } = await import('../../services/partners/levels.js');
    const done = await setTierByHand(user._id, String(req.body.tier));
    if (done.invalid) throw new ApiError('Unknown level', 400);
  }
  const changes = diffFields(before, termsView(await User.findById(user._id).select('partner').lean()));
  if (changes) {
    await saveAdminActivity(req, {
      tab: 'partners',
      action: 'update',
      resourceType: 'user',
      resourceId: user._id,
      resourceLabel: user.name || user.email,
      summary: 'Updated certified partner terms',
      changes,
    });
  }
  sendResponse(res, { message: 'Partner saved', data: { isPartner: isPartner(user) } });
});

/**
 * @route POST /api/v1/partners/users/:id/adjust { amount, note, requestKey? } — manual bonus or deduction.
 * `requestKey`: one per form opening, so pressing the button twice adds the money once.
 */
export const adjustPartner = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select('name email partner');
  if (!user) throw new ApiError('User not found', 404);
  const amount = roundMoney(req.body.amount);
  const note = String(req.body.note ?? '').trim();
  if (!amount) throw new ApiError('Enter a non-zero amount', 400);
  if (!note) throw new ApiError('A reason is required', 400);
  const key = `adjust:${user._id}:${req.body.requestKey || new mongoose.Types.ObjectId()}`;
  const before = (await partnerBalance(user._id)).available;
  const row = await addRow({ key, partner: user._id, kind: amount > 0 ? 'bonus' : 'deduction', amount, status: 'available', availableAt: new Date(), note, createdBy: req.user._id });
  if (row) {
    try {
      await saveAdminActivity(req, {
        tab: 'partners',
        action: 'update',
        resourceType: 'user',
        resourceId: user._id,
        resourceLabel: user.name || user.email,
        summary: `${amount > 0 ? 'Partner bonus' : 'Partner deduction'} ${Math.abs(amount)} EGP (${note})`,
        changes: { balance: { from: before, to: roundMoney(before + amount) } },
      });
    } catch (error) {
      // Not recorded, so not done.
      await CommissionTransaction.deleteOne({ _id: row._id });
      throw error;
    }
    void notifyPartner('adjustment', { userId: user._id, params: { amount, note } });
  }
  sendResponse(res, { statusCode: 201, message: 'Saved', data: { row: row ?? (await CommissionTransaction.findOne({ key }).lean()), balance: await partnerBalance(user._id) } });
});

/** @route PUT /api/v1/partners/users/:id/challenges/:challengeId { hidden } */
export const setChallengeVisibility = asyncHandler(async (req, res) => {
  const hidden = Boolean(req.body.hidden);
  const update = hidden
    ? { $addToSet: { 'partner.hiddenChallenges': oid(req.params.challengeId) } }
    : { $pull: { 'partner.hiddenChallenges': oid(req.params.challengeId) } };
  const user = await User.findByIdAndUpdate(req.params.id, update, { returnDocument: 'after' }).select('name email');
  if (!user) throw new ApiError('User not found', 404);
  recordAdminActivity(req, {
    tab: 'partners',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: `${hidden ? 'Hid' : 'Showed'} a partner challenge`,
  });
  sendResponse(res, { message: 'Saved', data: { hidden } });
});

// ── Admin: withdrawals ──

export const listWithdrawals = asyncHandler(async (req, res) => {
  // Asked for from sample money: nothing to transfer, so the team never sees them here.
  const real = await realPartners();
  const filter = { ...real };
  if (['pending', 'approved', 'paid', 'rejected'].includes(req.query.status)) filter.status = req.query.status;
  const list = await WithdrawalRequest.find(filter)
    .populate('partner', 'name email phone referralCode')
    .populate('processedBy', 'name')
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();
  const counts = await WithdrawalRequest.aggregate([{ $match: real }, { $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }]);
  // Promise date, days late, and what the partner could still withdraw — for the "pay now" panel.
  const payoutDays = (await getPartnerSettings()).partnerPayoutDays ?? 3;
  const open = list.filter((w) => OPEN_WITHDRAWAL.includes(w.status));
  const balances = new Map(await Promise.all([...new Set(open.map((w) => String(w.partner?._id)))].map(async (id) => [id, (await partnerBalance(id)).available])));
  const enriched = list.map((w) => {
    const dueAt = new Date(+new Date(w.createdAt) + payoutDays * DAY);
    const isOpen = OPEN_WITHDRAWAL.includes(w.status);
    return {
      ...w,
      dueAt,
      lateDays: isOpen && dueAt < new Date() ? Math.ceil((Date.now() - +dueAt) / DAY) : 0,
      ...(isOpen ? { partnerAvailable: balances.get(String(w.partner?._id)) ?? 0 } : {}),
    };
  });
  sendResponse(res, { message: 'Withdrawals', data: { list: enriched, counts, payoutDays } });
});

const moveWithdrawal = (from, to) =>
  asyncHandler(async (req, res) => {
    const reference = String(req.body?.reference ?? '').trim();
    const note = String(req.body?.note ?? '').trim();
    if (to === 'paid' && !reference) throw new ApiError('Enter the transfer reference', 400);
    if (to === 'rejected' && !note) throw new ApiError('Write the reason for the partner', 400);
    const current = await WithdrawalRequest.findById(req.params.id).select('partner status').lean();
    if (current && (await isDemoPartner(current.partner))) throw new ApiError('This request is sample data: there is nothing to transfer', 400, { code: 'SAMPLE' });
    const stamp = { approved: 'approvedAt', paid: 'paidAt', rejected: 'rejectedAt' }[to];
    const request = await WithdrawalRequest.findOneAndUpdate(
      { _id: req.params.id, status: { $in: from } },
      {
        $set: {
          status: to,
          [stamp]: new Date(),
          processedBy: req.user._id,
          ...(reference ? { reference } : {}),
          ...(note ? { adminNote: note } : {}),
        },
      },
      { returnDocument: 'after' }
    ).populate('partner', 'name email');
    if (!request) throw new ApiError('This request was already handled', 409);
    await saveAdminActivity(req, {
      tab: 'partnerPayouts',
      action: 'update',
      resourceType: 'withdrawal',
      resourceId: request._id,
      resourceLabel: request.partner?.name ?? '',
      summary: `Withdrawal ${to}: ${request.amount} EGP${reference ? ` (ref ${reference})` : ''}`,
      changes: { status: { from: current.status, to }, ...(reference ? { reference: { from: null, to: reference } } : {}) },
    });
    void notifyWithdrawalUpdated({ request });
    if (to === 'paid') void notifyPartner('withdrawalPaid', { userId: request.partner?._id, params: { amount: request.amount, reference } });
    if (to === 'rejected') void notifyPartner('withdrawalRejected', { userId: request.partner?._id, params: { amount: request.amount, reason: note } });
    sendResponse(res, { message: `Withdrawal ${to}`, data: request });
  });

export const approveWithdrawal = moveWithdrawal(['pending'], 'approved');

export const payWithdrawal = moveWithdrawal(['pending', 'approved'], 'paid');

export const rejectWithdrawal = moveWithdrawal(['pending', 'approved'], 'rejected');

// ── Statement: the partner's own, and the team's view of one ──

/** Whole Cairo days: `to` is the last day included. */
const statementQuery = (query) => {
  const day = (value, plus = 0) => {
    const [y, m, d] = String(value ?? '').split('-').map(Number);
    return y && m && d ? cairoMidnight(...((t) => [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()])(new Date(Date.UTC(y, m - 1, d + plus)))) : null;
  };
  return {
    from: day(query.from),
    to: day(query.to, 1),
    type: STATEMENT_TYPES.includes(query.type) ? query.type : null,
    page: Math.max(1, Number.parseInt(query.page, 10) || 1),
    limit: Math.max(5, Math.min(100, Number.parseInt(query.limit, 10) || 30)),
  };
};

const statementOwner = async (req) => {
  if (!req.params.id) return { user: req.user, team: false };
  const user = await User.findById(req.params.id).select('name email referralCode partner').lean();
  if (!user?.partner) throw new ApiError('Partner not found', 404);
  return { user, team: true };
};

/** @route GET /api/v1/partners/me/statement and /partners/users/:id/statement ?from&to&type&page&limit */
export const getStatement = asyncHandler(async (req, res) => {
  const { user, team } = await statementOwner(req);
  sendResponse(res, { message: 'Statement', data: await buildStatement(user._id, { ...statementQuery(req.query), team }) });
});

/** @route GET …/statement/export — the same rows as .xlsx */
export const exportStatement = asyncHandler(async (req, res) => {
  const { user, team } = await statementOwner(req);
  const query = statementQuery(req.query);
  const statement = await buildStatement(user._id, { ...query, limit: null, team });
  const workbook = buildStatementWorkbook(statement, { name: user.name, code: user.referralCode ?? '', from: req.query.from, to: req.query.to, team });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="statement-${user.referralCode || 'partner'}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
});

// ── Admin: reports ──

const buildReport = async (query) => {
  const { start, end, periodDays } = resolveReportDateRange(query);
  const onlyPartner = query.partner && mongoose.isValidObjectId(query.partner) ? oid(query.partner) : null;
  const settings = await getPartnerSettings();
  // Sample sales are not the store's sales, so they never enter the report. A sample partner's own report shows their
  // sample rows alone, with no share of the store.
  const samples = await demoPartnerIds();
  const demo = Boolean(onlyPartner && samples.some((id) => String(id) === String(onlyPartner)));
  const partners = await User.find(onlyPartner ? { _id: onlyPartner } : { 'partner.isPartner': true, _id: { $nin: samples } })
    .select('name email phone referralCode partner.since partner.tier partner.rateMode partner.rateBonus partner.commissionRate')
    .lean();
  const ids = partners.map((p) => p._id);
  const range = { createdAt: { $gte: start, $lte: end } };

  const [storeAgg, rows, withdrawals, awards] = await Promise.all([
    Order.aggregate([
      { $match: { ...range, orderStatus: { $nin: ['cancelled', 'returned'] }, paymentStatus: { $ne: 'refunded' }, pr: null } },
      { $group: { _id: null, orders: { $sum: 1 }, sales: { $sum: { $subtract: ['$subtotal', { $add: ['$discountAmount', { $ifNull: ['$returnedAmount', 0] }] }] } } } },
    ]),
    CommissionTransaction.find({ partner: { $in: ids }, ...range })
      .populate('buyer', 'name')
      .populate('order', 'orderStatus totalPrice customerName shippingAddress.phone')
      .populate({ path: 'award', select: 'challenge level', populate: { path: 'challenge', select: 'nameAr' } })
      .populate('reverses', 'kind')
      .sort({ createdAt: -1 })
      .lean(),
    WithdrawalRequest.find({ partner: { $in: ids }, ...range }).populate('partner', 'name').sort({ createdAt: -1 }).lean(),
    ChallengeAward.find({ partner: { $in: ids }, ...range, status: { $ne: 'cancelled' } })
      .populate('challenge', 'nameAr levels')
      .populate('partner', 'name')
      .lean(),
  ]);
  const store = { orders: storeAgg[0]?.orders ?? 0, sales: roundMoney(storeAgg[0]?.sales ?? 0) };
  const shareOf = (sales) => (store.sales && !demo ? roundMoney((sales / store.sales) * 100) : 0);
  const isLive = (r) => standing(r) !== 'reversed';
  /** What a row counts as: a reversal counts against the kind it corrects. */
  const kindOf = (r) => (r.kind === 'reversal' ? r.reverses?.kind ?? 'order' : r.kind);
  const netBase = (r) => (r.base || 0) - (r.returnedBase || 0);

  const ranking = partners
    .map((p) => {
      const mine = rows.filter((r) => String(r.partner) === String(p._id));
      const orders = mine.filter((r) => r.kind === 'order' && isLive(r));
      const sales = roundMoney(orders.reduce((s, r) => s + netBase(r), 0));
      // Money: every row that stands, corrections included.
      const money = (kinds) => roundMoney(mine.filter((r) => r.status !== 'reversed' && kinds.includes(kindOf(r))).reduce((s, r) => s + r.amount, 0));
      const commission = money(['order']);
      const challenges = money(['challenge']);
      const campaigns = money(['campaign']);
      const adjustments = money(['bonus', 'deduction']);
      const paid = roundMoney(
        withdrawals.filter((w) => String(w.partner?._id) === String(p._id) && w.status === 'paid').reduce((s, w) => s + w.amount, 0)
      );
      return {
        _id: p._id,
        name: p.name,
        email: p.email,
        phone: p.phone,
        code: p.referralCode,
        rate: baseRateFor(p, settings),
        orders: orders.length,
        reversed: mine.filter((r) => r.kind === 'order' && !isLive(r)).length,
        customers: new Set(orders.map((r) => String(r.buyer?._id ?? r.order?.shippingAddress?.phone ?? r._id))).size,
        sales,
        share: shareOf(sales),
        commission,
        challenges,
        campaigns,
        adjustments,
        total: roundMoney(commission + challenges + campaigns + adjustments),
        paid,
      };
    })
    .sort((a, b) => b.sales - a.sales);

  const totals = ranking.reduce(
    (t, r) => ({
      orders: t.orders + r.orders,
      sales: roundMoney(t.sales + r.sales),
      commission: roundMoney(t.commission + r.commission),
      challenges: roundMoney(t.challenges + r.challenges),
      campaigns: roundMoney(t.campaigns + r.campaigns),
      total: roundMoney(t.total + r.total),
      paid: roundMoney(t.paid + r.paid),
    }),
    { orders: 0, sales: 0, commission: 0, challenges: 0, campaigns: 0, total: 0, paid: 0 }
  );

  // Sales / commission over the period: one bucket per Cairo day, or per week past 62 days.
  const cairoDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  const weekly = periodDays > 62;
  const bucketOf = (d) => {
    const day = cairoDay(d);
    if (!weekly) return day;
    const t = new Date(`${day}T00:00:00Z`);
    t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 1) % 7)); // weeks start on Saturday
    return t.toISOString().slice(0, 10);
  };
  const buckets = new Map();
  for (let t = new Date(`${cairoDay(start)}T00:00:00Z`); t <= end; t.setUTCDate(t.getUTCDate() + 1)) {
    const key = bucketOf(t);
    if (!buckets.has(key)) buckets.set(key, { date: key, sales: 0, commission: 0, orders: 0 });
  }
  for (const r of rows) {
    if (r.kind !== 'order' || !isLive(r)) continue;
    const b = buckets.get(bucketOf(r.createdAt));
    if (!b) continue;
    b.sales += netBase(r);
    b.commission += r.amount || 0;
    b.orders += 1;
  }
  const series = [...buckets.values()].map((b) => ({ ...b, sales: roundMoney(b.sales), commission: roundMoney(b.commission) }));

  const challengeSummary = {
    count: awards.length,
    confirmed: awards.filter((a) => a.status === 'confirmed').length,
    cash: roundMoney(awards.filter((a) => a.rewardType === 'cash').reduce((sum, a) => sum + a.value, 0)),
    points: awards.filter((a) => a.rewardType === 'points').reduce((sum, a) => sum + a.value, 0),
    boosts: awards.filter((a) => a.rewardType === 'boost').length,
  };
  const withdrawalSummary = Object.fromEntries(
    ['pending', 'approved', 'paid', 'rejected'].map((st) => {
      const list = withdrawals.filter((w) => w.status === st);
      return [st, { count: list.length, amount: roundMoney(list.reduce((sum, w) => sum + w.amount, 0)) }];
    })
  );

  return {
    demo,
    period: { ...formatReportPeriodIso(start, end), days: periodDays },
    interval: weekly ? 'weekly' : 'daily',
    series,
    challengeSummary,
    withdrawalSummary,
    store,
    totals: { ...totals, partners: ranking.length, share: shareOf(totals.sales) },
    ranking,
    orders: rows
      .filter((r) => r.kind === 'order')
      .map((r) => ({
        partner: partners.find((p) => String(p._id) === String(r.partner))?.name ?? '',
        orderId: r.order?._id ?? null,
        customer: r.buyer?.name ?? r.order?.customerName ?? r.demo?.customer ?? '—',
        base: r.base,
        rate: r.rate,
        amount: r.amount,
        status: standing(r),
        orderStatus: r.order?.orderStatus ?? '',
        createdAt: r.createdAt,
      })),
    challenges: awards.map((a) => ({
      partner: a.partner?.name ?? '',
      challenge: a.challenge?.nameAr ?? '',
      level: stepOf(a.challenge?.levels, a) + 1,
      target: a.target,
      rewardType: a.rewardType,
      value: a.value,
      status: a.status,
      createdAt: a.createdAt,
    })),
    withdrawals: withdrawals.map((w) => ({
      partner: w.partner?.name ?? '',
      amount: w.amount,
      method: w.method?.type,
      account: w.method?.account,
      status: w.status,
      reference: w.reference,
      createdAt: w.createdAt,
      paidAt: w.paidAt,
    })),
  };
};

/** @route GET /api/v1/partners/reports?period|startDate&endDate[&partner] */
export const getPartnersReport = asyncHandler(async (req, res) => {
  const report = await buildReport(req.query);
  sendResponse(res, {
    message: 'Partners report',
    data: { ...report, orders: report.orders.slice(0, 200) },
  });
});

/** @route GET /api/v1/partners/reports/export — styled .xlsx (all partners or ?partner=id). */
export const exportPartnersReport = asyncHandler(async (req, res) => {
  const report = await buildReport(req.query);
  const single = req.query.partner ? report.ranking[0] : null;
  const workbook = await buildPartnersWorkbook(report, { single });
  const name = `partners${single ? `-${single.code || 'partner'}` : ''}-${report.period.start}-to-${report.period.end}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  await workbook.xlsx.write(res);
  res.end();
});
