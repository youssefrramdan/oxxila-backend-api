// src/controllers/partners/automation.controller.js — the messages the program sends on its own: on or off, and when.
import asyncHandler from 'express-async-handler';
import PartnerNotification from '../../models/PartnerNotification.js';
import { NOTICES, SEND_HOURS, WELCOME } from '../../services/partners/automation.js';
import { getPartnerSettings } from '../../services/partners/program.js';
import { DAY } from '../../services/partners/shared.js';
import { diffFields, recordAdminActivity } from '../../utils/adminActivity.js';
import sendResponse from '../../utils/apiResponse.js';

const SERIES = ['welcome', 'idle'];
const COUNTED_DAYS = 30;

const view = ({ welcome, idle, events }) => ({
  welcome: { enabled: welcome.enabled, since: welcome.since, days: [...welcome.days] },
  idle: { enabled: idle.enabled, since: idle.since, days: [...idle.days] },
  events: Object.fromEntries(NOTICES.map((key) => [key, events[key]])),
});

/** How many times each message was sent lately. */
const sentLately = async () => {
  const rows = await PartnerNotification.aggregate([
    { $match: { type: { $in: [...WELCOME, 'idle', ...NOTICES] }, demo: { $ne: true }, createdAt: { $gte: new Date(Date.now() - COUNTED_DAYS * DAY) } } },
    { $group: { _id: { type: '$type', step: '$params.step' }, n: { $sum: 1 } } },
  ]);
  return Object.fromEntries(rows.map((r) => [r._id.type === 'idle' ? `idle${r._id.step}` : r._id.type, r.n]));
};

const answer = async (settings) => ({ ...view(settings.partnersHub.automation), sent: await sentLately(), countedDays: COUNTED_DAYS, hours: SEND_HOURS });

/** @route GET /api/v1/partners/automation */
export const getAutomation = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Automatic messages', data: await answer(await getPartnerSettings()) });
});

/** @route PUT /api/v1/partners/automation { welcome?: {enabled,days}, idle?: {enabled,days}, events?: {…} } */
export const saveAutomation = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const before = view(settings.partnersHub.automation);
  const set = (key, value) => settings.set(`partnersHub.automation.${key}`, value);
  for (const name of SERIES) {
    const { enabled, days } = req.body[name] ?? {};
    if (days) set(`${name}.days`, days);
    if (enabled === undefined || enabled === before[name].enabled) continue;
    set(`${name}.enabled`, enabled);
    // Counted from now: switching it on never writes to partners about the past.
    if (enabled) set(`${name}.since`, new Date());
  }
  for (const key of NOTICES) if (req.body.events?.[key] !== undefined) set(`events.${key}`, req.body.events[key]);
  settings.updatedBy = req.user._id;
  await settings.save();
  const after = view(settings.partnersHub.automation);
  const flat = (v) => ({ ...Object.fromEntries(SERIES.flatMap((n) => [[n, v[n].enabled], [`${n}Days`, v[n].days.join(', ')]])), ...v.events });
  recordAdminActivity(req, { tab: 'partners', action: 'update', resourceType: 'settings', resourceId: settings._id, resourceLabel: 'Automatic messages', summary: 'Changed the automatic partner messages', changes: diffFields(flat(before), flat(after)) });
  sendResponse(res, { message: 'Saved', data: await answer(settings) });
});
