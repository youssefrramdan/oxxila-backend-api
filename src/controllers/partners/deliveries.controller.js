// src/controllers/partners/deliveries.controller.js
//
// Phase 5, the partner's side of «تسليماتي»: my tasks and what I delivered, adding a post / story,
// answering «هو ده؟», fixing a content, asking for more time, reporting a product problem, quitting.
// Contract: docs/partners-hub/plans/phase5-api.md §6. Writes need an active partner (routes add that).
import asyncHandler from 'express-async-handler';
import MediaFile from '../../models/MediaFile.js';
import PartnerContent from '../../models/PartnerContent.js';
import { langOf } from '../../services/partners/campaigns/index.js';
import { addByPartner, cfg, confirmByPartner, notifyTeam, partnerOwnsFile, resubmitByPartner, settleWaiting, taskLabel } from '../../services/partners/content/content.js';
import { backfillDeliveries, extendByPartner, loadTask, quitAfterReceipt, refreshDelivery, reportProblem } from '../../services/partners/content/delivery.js';
import { deliveredList, hasTasks, myContent, taskCards, taskLabels } from '../../services/partners/content/serialize.js';
import { checkUpload, receiveFiles, saveUpload, streamMedia, uploaded } from '../../services/partners/content/storage.js';
import { parseTaskField } from '../../services/partners/content/tasks.js';
import { getPartnerSettings } from '../../services/partners/program.js';
import { effectiveTabs } from '../../services/partners/view.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';

const err = (message, status, code, details) => new ApiError(message, status, { code, ...(details ? { details } : {}) });
const bool = (v) => v === true || v === 'true' || v === '1' || v === 1 || v === 'on';

/** Multipart middleware for the partner routes. */
export const partnerUpload = (fields) => receiveFiles(fields, getPartnerSettings);

/** Deliveries need the tab, except for a partner who already has a task (hiding never interrupts work). */
export const requireDeliveriesTab = asyncHandler(async (req, res, next) => {
  const settings = await getPartnerSettings();
  if (effectiveTabs(req.user, settings).deliveries || (await hasTasks(req.user._id))) return next();
  return next(err('Deliveries are not open for you', 403, 'TAB_OFF'));
});

const notFound = () => err('Not found', 404, 'NOT_FOUND');

const ownTask = async (req) => {
  const task = await loadTask(req.params.kind, req.params.item, { partnerId: req.user._id });
  if (!task) throw notFound();
  return task;
};

const oneCard = async (req, task) => {
  const settings = await getPartnerSettings();
  const [card] = await taskCards(req.user._id, { lang: langOf(req.user, req.query), settings, only: (t) => String(t.doc._id) === String(task.doc._id) });
  return card ?? null;
};

/** @route GET /api/v1/partners/me/deliveries */
export const myDeliveries = asyncHandler(async (req, res) => {
  const [settings] = await Promise.all([getPartnerSettings(), backfillDeliveries({ partnerId: req.user._id })]);
  await settleWaiting(req.user._id);
  // Everything below only reads, so it runs at once.
  const lang = langOf(req.user, req.query);
  const [cards, waiting, delivered] = await Promise.all([
    taskCards(req.user._id, { lang, settings }),
    PartnerContent.countDocuments({ partner: req.user._id, status: 'awaiting_partner' }),
    deliveredList(req.user._id),
  ]);
  const shown = cards.filter((c) => c.delivery.state !== 'done' && c.delivery.state !== 'quit' && c.delivery.state !== 'missed');
  const meta = cfg(settings).meta ?? {};
  sendResponse(res, {
    message: 'Deliveries',
    data: {
      due: shown,
      delivered,
      counts: {
        due: shown.filter((c) => ['due', 'late', 'changes'].includes(c.delivery.state)).length + waiting,
        review: shown.filter((c) => c.delivery.state === 'in_review').length,
        done: cards.filter((c) => c.delivery.state === 'done').length,
      },
      meta: { ok: meta.enabled ? meta.health?.ok !== false : true, igTags: Boolean(meta.enabled && meta.igTags) },
    },
  });
});

/** @route GET /api/v1/partners/me/deliveries/:kind/:item */
export const myDelivery = asyncHandler(async (req, res) => {
  const task = await ownTask(req);
  await refreshDelivery(task);
  const card = await oneCard(req, task);
  const lang = langOf(req.user, req.query);
  const p = task.parent;
  const pick = (ar, en) => (lang === 'en' ? en || ar : ar || en);
  const requirements =
    task.kind === 'campaign'
      ? { goal: pick(p.goalAr, p.goalEn), dos: (p.dos ?? []).map((d) => pick(d.ar, d.en)), donts: (p.donts ?? []).map((d) => pick(d.ar, d.en)), exampleUrl: p.exampleUrl ?? null, minSeconds: p.content?.minSeconds ?? null, maxSeconds: p.content?.maxSeconds ?? null }
      : { ideas: lang === 'en' ? p.ideasEn : p.ideasAr, idea: task.doc.idea ?? null };
  sendResponse(res, { message: 'Delivery', data: { ...card, requirements } });
});

/** @route POST /api/v1/partners/me/content (multipart or JSON) */
export const addContent = asyncHandler(async (req, res) => {
  const b = req.body ?? {};
  if (!['post', 'story'].includes(b.type)) throw err('type must be post or story', 400, 'BAD_REQUEST');
  const settings = await getPartnerSettings();
  const c = await addByPartner({
    user: req.user,
    type: b.type,
    url: b.url,
    platform: b.platform,
    format: b.format,
    task: parseTaskField(b.task),
    adsConsent: bool(b.adsConsent),
    files: { screenshot: uploaded(req, 'screenshot'), story: uploaded(req, 'story') },
    settings,
  });
  const labels = await taskLabels([c]);
  sendResponse(res, { statusCode: 201, message: 'Sent for review', data: myContent(c.toObject(), labels) });
});

const ownContent = async (req) => {
  const c = await PartnerContent.findOne({ _id: req.params.id, partner: req.user._id });
  if (!c) throw notFound();
  return c;
};

/** @route POST /api/v1/partners/me/content/:id/confirm { answer, task? } */
export const confirmContent = asyncHandler(async (req, res) => {
  const c = await ownContent(req);
  await confirmByPartner(c, { answer: req.body.answer, task: parseTaskField(req.body.task) });
  sendResponse(res, { message: 'Saved', data: myContent(c.toObject(), await taskLabels([c])) });
});

/** @route POST /api/v1/partners/me/content/:id/resubmit (multipart { url?, screenshot? }) */
export const resubmitContent = asyncHandler(async (req, res) => {
  const c = await ownContent(req);
  const settings = await getPartnerSettings();
  await resubmitByPartner(c, { url: req.body?.url, screenshot: uploaded(req, 'screenshot'), settings });
  sendResponse(res, { message: 'Sent again', data: myContent(c.toObject(), await taskLabels([c])) });
});

/** @route POST /api/v1/partners/me/deliveries/:kind/:item/extend { reason? } */
export const extendDelivery = asyncHandler(async (req, res) => {
  const task = await ownTask(req);
  const settings = await getPartnerSettings();
  await refreshDelivery(task);
  await extendByPartner(task, settings, req.body?.reason);
  sendResponse(res, { message: 'More time added', data: await oneCard(req, task) });
});

/** @route POST /api/v1/partners/me/deliveries/:kind/:item/problem (multipart { kind, note?, photo? }) */
export const reportDeliveryProblem = asyncHandler(async (req, res) => {
  const task = await ownTask(req);
  const b = req.body ?? {};
  if (!['not_arrived', 'broken', 'wrong'].includes(b.kind)) throw err('Choose the problem', 400, 'BAD_REQUEST');
  const settings = await getPartnerSettings();
  let photo = null;
  const file = uploaded(req, 'photo');
  if (file) {
    checkUpload(file, 'problem', cfg(settings).limits ?? {});
    photo = await saveUpload(file, { kind: 'problem', partner: req.user._id, task: { kind: task.kind, ref: task.parent._id }, uploadedBy: req.user._id, source: 'partner_upload', limits: cfg(settings).limits ?? {} });
  }
  try {
    await reportProblem(task, { kind: b.kind, note: b.note, photoId: photo?._id ?? null });
  } catch (error) {
    if (photo) await MediaFile.deleteOne({ _id: photo._id });
    throw error;
  }
  const label = await taskLabel(task.kind, task.parent, task.doc);
  await notifyTeam('مشكلة جديدة في منتج', [`${req.user.name} بلّغ عن مشكلة (${{ not_arrived: 'ما وصلش', broken: 'وصل مكسور', wrong: 'وصل غلط' }[b.kind]}) في ${label}.`], { path: '/partners/content/deliveries' });
  sendResponse(res, { message: 'We got it', data: await oneCard(req, task) });
});

/** @route POST /api/v1/partners/me/deliveries/:kind/:item/quit { reason } */
export const quitDelivery = asyncHandler(async (req, res) => {
  const task = await ownTask(req);
  await quitAfterReceipt(task, req.body?.reason);
  sendResponse(res, { message: 'Done', data: { ok: true } });
});

/** @route GET /api/v1/partners/me/files/:id — only the partner's own screenshot / story / problem photo. */
export const myFile = asyncHandler(async (req, res) => {
  const media = await MediaFile.findById(req.params.id);
  if (!partnerOwnsFile(req.user._id, media)) throw notFound();
  await streamMedia(req, res, media, { download: false });
});

