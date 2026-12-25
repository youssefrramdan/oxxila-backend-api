// src/controllers/partners/groups.controller.js — saved groups of partners.
import asyncHandler from 'express-async-handler';
import PartnerGroup from '../../models/PartnerGroup.js';
import { cleanRules, hasRule, membersOf } from '../../services/partners/groups.js';
import { diffFields, recordAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';

const person = (u) => ({ _id: u._id, name: u.name, code: u.referralCode ?? '', avatar: u.avatar || '' });
const card = (group, members) => ({ _id: group._id, name: group.name, rules: cleanRules(group.rules), count: members.length, members: members.map(person) });

const rulesOf = (req) => {
  const rules = cleanRules(req.body.rules);
  if (!hasRule(rules)) throw new ApiError('Choose at least one rule', 400, { code: 'NO_RULES' });
  return rules;
};
/** Rules as one line each, for the activity log. */
const flat = (group) => ({ name: group.name, ...cleanRules(group.rules), tiers: (group.rules.tiers ?? []).join(', ') });
const record = (req, action, group, summary, changes) =>
  recordAdminActivity(req, { tab: 'partners', action, resourceType: 'partnerGroup', resourceId: group._id, resourceLabel: group.name, summary, ...(changes ? { changes } : {}) });

/** @route GET /api/v1/partners/groups */
export const listGroups = asyncHandler(async (req, res) => {
  const groups = await PartnerGroup.find().sort({ createdAt: -1 }).lean();
  const members = await membersOf(groups.map((g) => cleanRules(g.rules)));
  sendResponse(res, { message: 'Groups', data: groups.map((g, i) => card(g, members[i])) });
});

/** @route POST /api/v1/partners/groups/preview { rules } */
export const previewGroup = asyncHandler(async (req, res) => {
  const [members] = await membersOf([cleanRules(req.body.rules)]);
  sendResponse(res, { message: 'Preview', data: { count: members.length, members: members.map(person) } });
});

/** @route POST /api/v1/partners/groups { name, rules } */
export const createGroup = asyncHandler(async (req, res) => {
  const group = await PartnerGroup.create({ name: req.body.name, rules: rulesOf(req), createdBy: req.user._id });
  record(req, 'create', group, `Saved the group "${group.name}"`);
  sendResponse(res, { statusCode: 201, message: 'Saved', data: card(group, (await membersOf([cleanRules(group.rules)]))[0]) });
});

/** @route PUT /api/v1/partners/groups/:id { name, rules } */
export const updateGroup = asyncHandler(async (req, res) => {
  const before = await PartnerGroup.findByIdAndUpdate(req.params.id, { $set: { name: req.body.name, rules: rulesOf(req) } }, { returnDocument: 'before', runValidators: true }).lean();
  if (!before) throw new ApiError('Not found', 404);
  const group = await PartnerGroup.findById(before._id).lean();
  record(req, 'update', group, `Changed the group "${group.name}"`, diffFields(flat(before), flat(group)));
  sendResponse(res, { message: 'Saved', data: card(group, (await membersOf([cleanRules(group.rules)]))[0]) });
});

/** @route DELETE /api/v1/partners/groups/:id — the partners and what was sent to them stay. */
export const deleteGroup = asyncHandler(async (req, res) => {
  const group = await PartnerGroup.findByIdAndDelete(req.params.id).lean();
  if (!group) throw new ApiError('Not found', 404);
  record(req, 'delete', group, `Deleted the group "${group.name}"`);
  sendResponse(res, { message: 'Deleted', data: { _id: group._id } });
});
