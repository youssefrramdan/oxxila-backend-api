// src/controllers/partners/withdrawals.controller.js
//
// A partner's withdrawal after it is asked for: requested → approved → paid, or rejected, or cancelled by the partner.
// Approving and transferring are two permissions (`partnerPayouts`, `partnerTransfers`); one person may hold both.
// Every move is one compare-and-set on the status, so two people pressing at once move it once.
import asyncHandler from 'express-async-handler';
import MediaFile from '../../models/MediaFile.js';
import WithdrawalRequest from '../../models/WithdrawalRequest.js';
import { isDemoPartner, realPartners } from '../../services/partners/demo.js';
import { checkReceipt, receiveFiles, removeMedia, saveUpload, streamMedia, uploaded } from '../../services/partners/content/storage.js';
import { notifyWithdrawalUpdated } from '../../services/partners/emails.js';
import { notifyPartner } from '../../services/partners/notify.js';
import { canDecidePayouts } from '../../services/partners/permissions.js';
import { OPEN_WITHDRAWAL, getPartnerSettings, partnerBalance } from '../../services/partners/program.js';
import { DAY } from '../../services/partners/shared.js';
import { referenceKeyOf } from '../../services/partners/payouts.js';
import { saveAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';
import logger from '../../config/logger.js';

const STATUSES = ['pending', 'approved', 'paid', 'rejected', 'cancelled'];

/** What the team sees of a request: `receipt` says whether there is one, the file has its own route. */
const teamView = (w) => {
  const { referenceKey: _key, openKey: _open, receipt, ...rest } = w;
  return { ...rest, hasReceipt: Boolean(receipt) };
};

/** @route GET /api/v1/partners/withdrawals?status= */
export const listWithdrawals = asyncHandler(async (req, res) => {
  // Asked for from sample money: nothing to transfer, so the team never sees them here.
  const real = await realPartners();
  const filter = { ...real };
  if (STATUSES.includes(req.query.status)) filter.status = req.query.status;
  const [list, counts, settings] = await Promise.all([
    WithdrawalRequest.find(filter)
      .populate('partner', 'name email phone referralCode')
      .populate('processedBy', 'name')
      .populate('approvedBy', 'name')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean(),
    WithdrawalRequest.aggregate([{ $match: real }, { $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }]),
    getPartnerSettings(),
  ]);
  // Promise date, days late, and what the partner has left next to this request: under zero, it must not be paid.
  const payoutDays = settings.partnerPayoutDays ?? 3;
  const open = list.filter((w) => OPEN_WITHDRAWAL.includes(w.status));
  const balances = new Map(await Promise.all([...new Set(open.map((w) => String(w.partner?._id)))].map(async (id) => [id, (await partnerBalance(id)).available])));
  const enriched = list.map((w) => {
    const dueAt = new Date(+new Date(w.createdAt) + payoutDays * DAY);
    const isOpen = OPEN_WITHDRAWAL.includes(w.status);
    return {
      ...teamView(w),
      dueAt,
      lateDays: isOpen && dueAt < new Date() ? Math.ceil((Date.now() - +dueAt) / DAY) : 0,
      ...(isOpen ? { partnerAvailable: balances.get(String(w.partner?._id)) ?? 0 } : {}),
    };
  });
  sendResponse(res, { message: 'Withdrawals', data: { list: enriched, counts, payoutDays } });
});

const loadReal = async (id) => {
  const current = await WithdrawalRequest.findById(id).lean();
  if (!current) throw new ApiError('Withdrawal not found', 404);
  if (await isDemoPartner(current.partner)) throw new ApiError('This request is sample data: there is nothing to transfer', 400, { code: 'SAMPLE' });
  return current;
};

const handled = () => new ApiError('This request was already handled', 409, { code: 'HANDLED' });

/** Move a request once, write who did it, and undo the move when that cannot be written: not recorded, so not done. */
const move = async (req, current, { from, set, unset = {}, summary }) => {
  let request;
  try {
    request = await WithdrawalRequest.findOneAndUpdate(
      { _id: current._id, status: { $in: from } },
      { $set: { ...set, processedBy: req.user._id }, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      { returnDocument: 'after' }
    ).populate('partner', 'name email');
  } catch (error) {
    if (error?.code === 11000) throw new ApiError('This transfer reference is already on another withdrawal', 409, { code: 'REFERENCE_USED' });
    throw error;
  }
  if (!request) throw handled();
  try {
    await saveAdminActivity(req, {
      tab: set.status === 'paid' ? 'partnerTransfers' : 'partnerPayouts',
      action: 'update',
      resourceType: 'withdrawal',
      resourceId: request._id,
      resourceLabel: request.partner?.name ?? '',
      summary,
      changes: { status: { from: current.status, to: set.status }, ...(set.reference ? { reference: { from: null, to: set.reference } } : {}) },
    });
  } catch (error) {
    // Put back every field this move wrote, but only while it is still the last one.
    const back = { $set: {}, $unset: {} };
    for (const key of [...Object.keys(set), ...Object.keys(unset), 'processedBy']) {
      if (current[key] == null) back.$unset[key] = 1;
      else back.$set[key] = current[key];
    }
    await WithdrawalRequest.updateOne({ _id: request._id, status: set.status }, back);
    throw error;
  }
  void notifyWithdrawalUpdated({ request });
  return request;
};

/** @route POST /api/v1/partners/withdrawals/:id/approve — `partnerPayouts` */
export const approveWithdrawal = asyncHandler(async (req, res) => {
  const current = await loadReal(req.params.id);
  if (current.status !== 'pending') throw handled();
  await assertCovered(current);
  const request = await move(req, current, { from: ['pending'], set: { status: 'approved', approvedAt: new Date(), approvedBy: req.user._id }, summary: `Withdrawal approved: ${current.amount} EGP` });
  void notifyPartner('withdrawalApproved', { userId: request.partner?._id, params: { amount: request.amount } });
  sendResponse(res, { message: 'Withdrawal approved', data: teamView(request.toObject()) });
});

/** The balance already has this request taken out of it, so under zero means it is no longer covered (a late return). */
const assertCovered = async (current) => {
  const { available } = await partnerBalance(current.partner);
  if (available < 0) {
    throw new ApiError(`The partner's balance no longer covers this request: it is ${Math.abs(available)} EGP short`, 409, { code: 'BALANCE_SHORT', details: { short: Math.abs(available) } });
  }
};

/** Reads the receipt of a transfer: one picture or PDF. */
export const receiptUpload = receiveFiles(['receipt'], getPartnerSettings, { pdf: true });

/** @route POST /api/v1/partners/withdrawals/:id/pay { reference } + receipt? (multipart) — `partnerTransfers`, approved requests only */
export const payWithdrawal = asyncHandler(async (req, res) => {
  const reference = String(req.body.reference).trim();
  const current = await loadReal(req.params.id);
  if (current.status === 'pending') throw new ApiError('Approve this request first', 409, { code: 'NOT_APPROVED' });
  if (current.status !== 'approved') throw handled();
  await assertCovered(current);
  const file = uploaded(req, 'receipt');
  if (file) await checkReceipt(file);
  const receipt = file ? await saveReceipt(req, current, file) : null;
  let request;
  try {
    request = await move(req, current, {
      from: ['approved'],
      set: { status: 'paid', paidAt: new Date(), reference, referenceKey: referenceKeyOf(reference), ...(receipt ? { receipt: receipt._id } : {}) },
      unset: { openKey: 1 },
      summary: `Withdrawal paid: ${current.amount} EGP (ref ${reference})${receipt ? ', with a receipt' : ''}`,
    });
  } catch (error) {
    if (receipt) await removeMedia([receipt._id]);
    throw error;
  }
  void notifyPartner('withdrawalPaid', { userId: request.partner?._id, params: { amount: request.amount, reference } });
  sendResponse(res, { message: 'Withdrawal paid', data: teamView(request.toObject()) });
});

const saveReceipt = (req, current, file) =>
  saveUpload(file, { kind: 'receipt', partner: current.partner, uploadedBy: req.user._id, source: 'admin_upload' });

/** @route POST /api/v1/partners/withdrawals/:id/receipt (multipart) — add or replace the receipt of a paid request. */
export const setReceipt = asyncHandler(async (req, res) => {
  const current = await loadReal(req.params.id);
  if (current.status !== 'paid') throw new ApiError('Only a paid request has a receipt', 409, { code: 'NOT_PAID' });
  const file = uploaded(req, 'receipt');
  if (!file) throw new ApiError('Choose the receipt file', 400, { code: 'NO_FILE' });
  await checkReceipt(file);
  const receipt = await saveReceipt(req, current, file);
  try {
    const done = await WithdrawalRequest.updateOne({ _id: current._id, receipt: current.receipt ?? null }, { $set: { receipt: receipt._id } });
    if (!done.modifiedCount) throw handled();
    await saveAdminActivity(req, {
      tab: 'partnerTransfers', action: 'update', resourceType: 'withdrawal', resourceId: current._id, resourceLabel: '',
      summary: `${current.receipt ? 'Replaced' : 'Added'} the receipt of withdrawal ${current.reference}`,
    });
  } catch (error) {
    await WithdrawalRequest.updateOne({ _id: current._id, receipt: receipt._id }, { $set: { receipt: current.receipt ?? null } });
    await removeMedia([receipt._id]);
    throw error;
  }
  if (current.receipt) await removeMedia([current.receipt]).catch((error) => logger.error(`Old receipt not removed: ${error.message}`));
  sendResponse(res, { message: 'Receipt saved', data: { hasReceipt: true } });
});

/** @route POST /api/v1/partners/withdrawals/:id/reject { note } — a new request needs `partnerPayouts`; an approved one that could not be sent, either. */
export const rejectWithdrawal = asyncHandler(async (req, res) => {
  const note = String(req.body.note).trim();
  const current = await loadReal(req.params.id);
  if (!OPEN_WITHDRAWAL.includes(current.status)) throw handled();
  const from = canDecidePayouts(req) ? OPEN_WITHDRAWAL : ['approved'];
  if (!from.includes(current.status)) throw new ApiError('You do not have permission to decide on this request', 403);
  const request = await move(req, current, { from: [current.status], set: { status: 'rejected', rejectedAt: new Date(), adminNote: note }, unset: { openKey: 1 }, summary: `Withdrawal rejected: ${current.amount} EGP (${note})` });
  void notifyPartner('withdrawalRejected', { userId: request.partner?._id, params: { amount: request.amount, reason: note } });
  sendResponse(res, { message: 'Withdrawal rejected', data: teamView(request.toObject()) });
});

const sendReceipt = async (req, res, filter) => {
  const request = await WithdrawalRequest.findOne({ _id: req.params.id, status: 'paid', ...filter }).select('receipt').lean();
  const file = request?.receipt ? await MediaFile.findOne({ _id: request.receipt, kind: 'receipt' }) : null;
  if (!file) throw new ApiError('No receipt', 404, { code: 'NOT_FOUND' });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  await streamMedia(req, res, file, { cacheControl: 'private, no-store' });
};

/** @route GET /api/v1/partners/withdrawals/:id/receipt — the team */
export const getReceipt = asyncHandler((req, res) => sendReceipt(req, res, {}));

/** @route GET /api/v1/partners/me/withdrawals/:id/receipt — only the partner it was paid to */
export const getMyReceipt = asyncHandler((req, res) => sendReceipt(req, res, { partner: req.user._id }));

/** @route DELETE /api/v1/partners/me/withdrawals/:id — cancel while still pending. The request stays on record. */
export const cancelMyWithdrawal = asyncHandler(async (req, res) => {
  const request = await WithdrawalRequest.findOneAndUpdate(
    { _id: req.params.id, partner: req.user._id, status: 'pending' },
    { $set: { status: 'cancelled', cancelledAt: new Date() }, $unset: { openKey: 1 } }
  );
  if (!request) throw new ApiError('Only a pending request can be cancelled', 400);
  sendResponse(res, { message: 'Withdrawal cancelled', data: null });
});

