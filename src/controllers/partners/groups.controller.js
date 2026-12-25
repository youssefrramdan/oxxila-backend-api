// src/controllers/partners/groups.controller.js — saved groups of partners.
import asyncHandler from 'express-async-handler';
import PartnerGroup from '../../models/PartnerGroup.js';
import User from '../../models/User.js';
import { cleanRules, hasRule, membersOf } from '../../services/partners/groups.js';
import { diffFields, recordAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';

const person = (u) => ({ _id: u._id, name: u.name, code: u.referralCode ?? '', avatar: u.avatar || '' });

/** Groups as the admin page shows them: who is in each now, and who was added by hand (also when not active now). */
const cards = async (groups) => {
  const [members, added] = await Promise.all([membersOf(groups), User.find({ _id: { $in: groups.flatMap((g) => g.people ?? []) } }).select('name referralCode avatar').lean()]);
  const byId = new Map(added.map((u) => [String(u._id), person(u)]));
  return groups.map((g, i) => ({
    _id: g._id,
    name: g.name,
    rules: cleanRules(g.rules),
    people: (g.people ?? []).map((id) => byId.get(String(id))).filter(Boolean),
    count: members[i].length,
    members: members[i].map(person),
  }));
};

/** What was sent for the group: rules, people added by hand, or both. Only partners can be added. */
const contentOf = async (req) => {
  const rules = cleanRules(req.body.rules);
  const people = [...new Set((req.body.people ?? []).map(String))];
  if (!hasRule(rules) && !people.length) throw new ApiError('Choose a rule or add a partner', 400, { code: 'NO_RULES' });
  const known = people.length ? await User.countDocuments({ _id: { $in: people }, 'partner.since': { $ne: null } }) : 0;
  if (known !== people.length) throw new ApiError('Some of these are not partners', 400, { code: 'NOT_PARTNERS' });
  return { rules, people };
};
/** Rules as one line each, for the activity log. */
const flat = (group) => ({ name: group.name, ...cleanRules(group.rules), tiers: (group.rules.tiers ?? []).join(', '), addedByHand: (group.people ?? []).length });
const record = (req, action, group, summary, changes) =>
  recordAdminActivity(req, { tab: 'partners', action, resourceType: 'partnerGroup', resourceId: group._id, resourceLabel: group.name, summary, ...(changes ? { changes } : {}) });

/** @route GET /api/v1/partners/groups */
export const listGroups = asyncHandler(async (req, res) => {
  const groups = await PartnerGroup.find().sort({ createdAt: -1 }).lean();
  sendResponse(res, { message: 'Groups', data: await cards(groups) });
});

/** @route POST /api/v1/partners/groups/preview { rules, people? } */
export const previewGroup = asyncHandler(async (req, res) => {
  const [members] = await membersOf([{ rules: req.body.rules, people: req.body.people }]);
  sendResponse(res, { message: 'Preview', data: { count: members.length, members: members.map(person) } });
});

/** @route POST /api/v1/partners/groups { name, rules, people? } */
export const createGroup = asyncHandler(async (req, res) => {
  const group = await PartnerGroup.create({ name: req.body.name, ...(await contentOf(req)), createdBy: req.user._id });
  record(req, 'create', group, `Saved the group "${group.name}"`);
  sendResponse(res, { statusCode: 201, message: 'Saved', data: (await cards([group]))[0] });
});

/** @route PUT /api/v1/partners/groups/:id { name, rules, people? } */
export const updateGroup = asyncHandler(async (req, res) => {
  const before = await PartnerGroup.findByIdAndUpdate(req.params.id, { $set: { name: req.body.name, ...(await contentOf(req)) } }, { returnDocument: 'before', runValidators: true }).lean();
  if (!before) throw new ApiError('Not found', 404);
  const group = await PartnerGroup.findById(before._id).lean();
  record(req, 'update', group, `Changed the group "${group.name}"`, diffFields(flat(before), flat(group)));
  sendResponse(res, { message: 'Saved', data: (await cards([group]))[0] });
});

/** @route DELETE /api/v1/partners/groups/:id — the partners and what was sent to them stay. */
export const deleteGroup = asyncHandler(async (req, res) => {
  const group = await PartnerGroup.findByIdAndDelete(req.params.id).lean();
  if (!group) throw new ApiError('Not found', 404);
  record(req, 'delete', group, `Deleted the group "${group.name}"`);
  sendResponse(res, { message: 'Deleted', data: { _id: group._id } });
});
