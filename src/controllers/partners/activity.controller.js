// src/controllers/partners/activity.controller.js — who did what in the partners section, with the value before and after.
// The full log of the store stays with the super admin; here everyone reads only the parts they may already open.
import asyncHandler from 'express-async-handler';
import AdminActivityLog from '../../models/AdminActivityLog.js';
import User from '../../models/User.js';
import { loadProducts } from '../../services/partners/campaigns/basics.js';
import { canSeePartnerMoney } from '../../services/partners/permissions.js';
import { cairoMidnight } from '../../services/partners/program.js';
import { DAY, escapeRegex } from '../../services/partners/shared.js';
import { enrichActivityLogs } from '../../utils/adminActivityLabels.js';
import { userHasPermission } from '../../utils/adminRole.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';

export const PARTNER_TABS = ['partners', 'partnerContent', 'partnerPayouts', 'partnerTransfers', 'knowledge'];
const PAGE = 25;

const dayStart = (day) => cairoMidnight(...day.split('-').map(Number));

const ID = /\b[a-f0-9]{24}\b/g;

/** Products and partners inside an entry are kept as ids: put their names there. */
const withNames = async (rows) => {
  const ids = [...new Set(rows.flatMap((r) => `${r.resourceLabel} ${JSON.stringify(r.changes ?? '')}`.match(ID) ?? []))];
  if (!ids.length) return rows;
  const [products, people] = await Promise.all([loadProducts(ids), User.find({ _id: { $in: ids } }).select('name').lean()]);
  const names = new Map([...[...products].map(([id, p]) => [id, p.nameAr]), ...people.map((u) => [String(u._id), u.name])]);
  const named = (value) => (typeof value === 'string' ? value.replace(ID, (id) => names.get(id) || id) : value);
  return rows.map((r) => ({
    ...r,
    resourceLabel: named(r.resourceLabel),
    changes: r.changes ? Object.fromEntries(Object.entries(r.changes).map(([key, c]) => [key, { from: named(c?.from), to: named(c?.to) }])) : null,
  }));
};

const MONEY_FIELDS = ['cash', 'budgetCash'];
const withoutMoney = (row) => (row.changes ? { ...row, changes: Object.fromEntries(Object.entries(row.changes).filter(([key]) => !MONEY_FIELDS.includes(key))) } : row);

/** @route GET /api/v1/partners/activity?tab&action&actor&resource&q&from&to&page */
export const listPartnerActivity = asyncHandler(async (req, res) => {
  const tabs = PARTNER_TABS.filter((tab) => userHasPermission(req.user, tab, 'read'));
  const { tab, action, actor, resource, q, from, to } = req.query;
  if (!tabs.length || (tab && !tabs.includes(tab))) throw new ApiError('You do not have permission to perform this action', 403);
  // What the team added to or took from a balance is partner money, wherever it was written down.
  const money = canSeePartnerMoney(req);
  const seen = money ? {} : { 'changes.balance': { $exists: false } };
  const text = q ? { $regex: escapeRegex(q), $options: 'i' } : null;
  const filter = {
    ...seen,
    tab: tab || { $in: tabs },
    ...(action ? { action } : {}),
    ...(actor ? { actor } : {}),
    ...(resource ? { resourceId: resource } : {}),
    ...(from || to ? { createdAt: { ...(from ? { $gte: dayStart(from) } : {}), ...(to ? { $lt: dayStart(new Date(Date.parse(`${to}T12:00:00Z`) + DAY).toISOString().slice(0, 10)) } : {}) } } : {}),
    ...(text ? { $or: [{ summary: text }, { resourceLabel: text }, { actorName: text }] } : {}),
  };
  const page = Number(req.query.page) || 1;
  const [rows, total, actors] = await Promise.all([
    AdminActivityLog.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * PAGE).limit(PAGE).select('-actorEmail').lean(),
    AdminActivityLog.countDocuments(filter),
    AdminActivityLog.aggregate([{ $match: { ...seen, tab: { $in: tabs } } }, { $sort: { createdAt: -1 } }, { $group: { _id: '$actor', name: { $first: '$actorName' } } }, { $sort: { name: 1 } }]),
  ]);
  sendResponse(res, { message: 'Partner activity', data: { rows: (await withNames(await enrichActivityLogs(rows))).map((row) => (money ? row : withoutMoney(row))), total, page, pages: Math.max(1, Math.ceil(total / PAGE)), tabs, actors } });
});
