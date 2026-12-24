// src/controllers/partners/risk.controller.js — cases the team should look at, and what they decide.
import asyncHandler from 'express-async-handler';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import PartnerCase from '../../models/PartnerCase.js';
import { settleOrder } from '../../services/partners/ledger.js';
import { canSeePartnerMoney } from '../../services/partners/permissions.js';
import { commissionBase, reconcileOrderCommission } from '../../services/partners/program.js';
import { casesOf, countCases } from '../../services/partners/risk.js';
import { orderRef } from '../../services/partners/shared.js';
import { saveAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';

const LIMIT = 20;

/** The customer's phone and the commission are for those who may decide: `commissions` is null for the others. */
const caseView = (row, commissions) => {
  const { order, key: _key, __v, ...rest } = row;
  const money = commissions?.get(String(order?._id));
  return {
    ...rest,
    order: order
      ? { _id: order._id, ref: orderRef(order._id), createdAt: order.createdAt, state: order.orderStatus, customer: order.customerName || order.user?.name || '—', ...(commissions ? { phone: order.shippingAddress?.phone ?? '' } : {}), sales: commissionBase(order) }
      : null,
    ...(money ? { commission: money.amount } : {}),
  };
};

/** @route GET /api/v1/partners/risk?status=open|closed&partner=&page= */
export const listCases = asyncHandler(async (req, res) => {
  const page = Number(req.query.page) || 1;
  const mine = req.query.partner ? casesOf(req.query.partner) : {};
  const filter = { ...mine, status: req.query.status === 'closed' ? { $ne: 'open' } : 'open' };
  const [list, total, open] = await Promise.all([
    PartnerCase.find(filter)
      .sort(req.query.status === 'closed' ? { decidedAt: -1, updatedAt: -1 } : { held: -1, score: -1, createdAt: -1 })
      .skip((page - 1) * LIMIT)
      .limit(LIMIT)
      .populate('partner', 'name')
      .populate('other', 'name')
      .populate('decidedBy', 'name')
      .populate({ path: 'order', select: 'createdAt orderStatus customerName user shippingAddress.phone subtotal discountAmount returnedAmount', populate: { path: 'user', select: 'name' } })
      .lean(),
    PartnerCase.countDocuments(filter),
    countCases(mine),
  ]);
  const commissions = canSeePartnerMoney(req)
    ? new Map((await CommissionTransaction.find({ kind: 'order', order: { $in: list.map((c) => c.order?._id).filter(Boolean) } }).select('order amount').lean()).map((r) => [String(r.order), r]))
    : null;
  sendResponse(res, { message: 'Cases', data: { list: list.map((row) => caseView(row, commissions)), open, total, page, pages: Math.max(1, Math.ceil(total / LIMIT)) } });
});

/** @route GET /api/v1/partners/risk/count */
export const countOpenCases = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Open cases', data: await countCases() });
});

/**
 * @route POST /api/v1/partners/risk/:id/decide { decision: 'released' | 'refused', note }
 * A decision can be changed later: the ledger follows, with a reversal row when the money was already available.
 */
export const decideCase = asyncHandler(async (req, res) => {
  const { decision } = req.body;
  const note = req.body.note ?? '';
  const current = await PartnerCase.findById(req.params.id).lean();
  if (!current) throw new ApiError('Case not found', 404);
  if (decision === 'refused' && current.kind !== 'order') throw new ApiError('Only the commission of an order can be cancelled', 400, { code: 'NOT_AN_ORDER' });
  if (current.status === 'moot' || current.status === decision) throw new ApiError('This case was already handled', 409, { code: 'HANDLED' });

  const set = { status: decision, note, held: false, decidedBy: req.user._id, decidedAt: new Date() };
  const done = await PartnerCase.findOneAndUpdate({ _id: current._id, status: current.status, updatedAt: current.updatedAt }, { $set: set }, { returnDocument: 'after' }).lean();
  if (!done) throw new ApiError('This case was already handled', 409, { code: 'HANDLED' });
  try {
    await saveAdminActivity(req, {
      tab: 'partnerPayouts',
      action: 'update',
      resourceType: 'partnerCase',
      resourceId: current._id,
      resourceLabel: current.order ? orderRef(current.order) : 'Partner case',
      summary: decision === 'refused' ? 'Cancelled the commission of a reviewed order' : 'Reviewed a partner case: nothing wrong',
      changes: { status: { from: current.status, to: decision }, ...(note ? { note: { from: current.note || null, to: note } } : {}) },
    });
  } catch (error) {
    // Not recorded, so not done.
    const { status, note: was, held, decidedBy, decidedAt } = current;
    await PartnerCase.updateOne({ _id: current._id, updatedAt: done.updatedAt }, { $set: { status, note: was, held, decidedBy, decidedAt } });
    throw error;
  }
  if (current.order) {
    await CommissionTransaction.updateOne({ order: current.order, kind: 'order' }, { $set: { review: decision } });
    await settleOrder(current.order);
    // Prizes, level and sales campaigns count this order, or stop counting it.
    void reconcileOrderCommission(current.order);
    void import('../../services/partners/campaigns/sales.js').then((m) => m.recheckSalesFor(current.partner));
  }
  sendResponse(res, { message: 'Decision saved', data: { _id: done._id, status: done.status } });
});
