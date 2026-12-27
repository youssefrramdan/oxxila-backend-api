// src/controllers/partners/emails.controller.js — what happened to every partner email, and sending the failed ones again.
import asyncHandler from 'express-async-handler';
import PartnerEmail from '../../models/PartnerEmail.js';
import User from '../../models/User.js';
import { contactEmail } from '../../services/partners/access.js';
import { problemsOf, saveContactEmail } from '../../services/partners/addresses.js';
import { requeueFailed, shownStatus } from '../../services/partners/mailQueue.js';
import { isPartner } from '../../services/partners/program.js';
import { oid } from '../../services/partners/shared.js';
import { recordAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';

const STATUS = { delivered: ['delivered'], failed: ['failed'], pending: ['queued', 'sending', 'sent'] };
const PAGE = 30;

/** @route GET /api/v1/partners/emails?status&batch&partner&page */
export const listEmails = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const base = { ...(req.query.batch ? { batch: req.query.batch } : {}), ...(req.query.partner ? { partner: oid(req.query.partner) } : {}) };
  const filter = { ...base, ...(req.query.status ? { status: { $in: STATUS[req.query.status] } } : {}) };
  const [rows, total, sums] = await Promise.all([
    PartnerEmail.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * PAGE).limit(PAGE).select('partner type to subject status code detail createdAt sentAt doneAt resends').populate('partner', 'name referralCode').lean(),
    PartnerEmail.countDocuments(filter),
    PartnerEmail.aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  const counts = { delivered: 0, failed: 0, pending: 0 };
  for (const { _id, n } of sums) counts[shownStatus(_id)] += n;
  sendResponse(res, {
    message: 'Emails',
    data: {
      rows: rows.map(({ partner, status, ...row }) => ({ ...row, status: shownStatus(status), partner: partner ? { _id: partner._id, name: partner.name, code: partner.referralCode ?? '' } : null })),
      counts,
      total,
      page,
      pages: Math.max(1, Math.ceil(total / PAGE)),
    },
  });
});

/** @route POST /api/v1/partners/emails/resend-failed { batch } or { ids } — only the failed ones; nobody else is written to. */
export const resendFailedEmails = asyncHandler(async (req, res) => {
  const filter = req.body.ids ? { _id: { $in: req.body.ids.map(oid) } } : { batch: req.body.batch };
  const done = await requeueFailed(filter, async (id) => {
    const user = await User.findById(id).select('email partner.contactEmail').lean();
    return user ? contactEmail(user) : '';
  });
  if (done.requeued) {
    recordAdminActivity(req, { tab: 'partners', action: 'update', resourceType: 'partnerMessage', resourceId: req.user._id, resourceLabel: 'Partner emails', summary: `Sent ${done.requeued} failed emails again` });
  }
  sendResponse(res, { message: 'Sending again', data: done });
});

/** @route GET /api/v1/partners/emails/addresses — active partners with no usable address, one that bounces, or one they share. */
export const listBadAddresses = asyncHandler(async (req, res) => {
  const users = await User.find({ 'partner.isPartner': true }).select('name email referralCode partner.contactEmail').sort({ name: 1 }).lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const card = (id) => ({ _id: id, name: byId.get(id)?.name ?? '', code: byId.get(id)?.referralCode ?? '' });
  const problems = await problemsOf(users);
  sendResponse(res, {
    message: 'Addresses to fix',
    data: { partners: users.length, rows: [...problems].map(([id, p]) => ({ ...card(id), email: p.email, codes: p.codes, suggestion: p.suggestion, sharedWith: p.sharedWith.map(card) })) },
  });
});

/** @route PUT /api/v1/partners/users/:id/contact-email { email, allowShared? } — '' goes back to the account's own address. */
export const setContactEmail = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select('name email partner').lean();
  if (!user || (!isPartner(user) && user.partner?.status !== 'suspended')) throw new ApiError('Partner not found', 404);
  const email = await saveContactEmail(user, req.body.email, { allowShared: req.body.allowShared === true });
  recordAdminActivity(req, { tab: 'partners', action: 'update', resourceType: 'user', resourceId: user._id, resourceLabel: user.name, summary: 'Changed the address of a partner for program emails' });
  sendResponse(res, { message: 'Saved', data: { email } });
});
