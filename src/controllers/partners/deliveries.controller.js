// src/controllers/partners/deliveries.controller.js
//
// Phase 5, the partner's side of «تسليماتي»: my tasks and what I delivered, adding a post / story,
// answering «هو ده؟», fixing a content, asking for more time, reporting a product problem, quitting.
// Contract: docs/partners-hub/plans/phase5-api.md §6. Writes need an active partner (routes add that).
import asyncHandler from 'express-async-handler';
import MediaFile from '../../models/MediaFile.js';
import MediaUpload from '../../models/MediaUpload.js';
import PartnerContent from '../../models/PartnerContent.js';
import { MAX_FILE_MB, PIECE_BYTES, addPiece, dropUpload, openUpload, receivedOf, uploadState } from '../../services/mediaLibrary.js';
import { langOf } from '../../services/partners/campaigns/index.js';
import { addByPartner, cfg, confirmByPartner, needsStatShots, notifyTeam, partnerMaySendFile, partnerOwnsFile, readNoFile, resubmitByPartner, settleWaiting, taskLabel } from '../../services/partners/content/content.js';
import { backfillDeliveries, extendByPartner, loadTask, quitAfterReceipt, refreshDelivery, reportProblem } from '../../services/partners/content/delivery.js';
import { deliveredList, hasTasks, myContent, taskCards, taskLabels } from '../../services/partners/content/serialize.js';
import { checkUpload, receiveFiles, saveUpload, streamMedia, uploaded, uploadedAll } from '../../services/partners/content/storage.js';
import { parseTaskField } from '../../services/partners/content/tasks.js';
import { getPartnerSettings } from '../../services/partners/program.js';
import { effectiveTabs } from '../../services/partners/view.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';

const err = (message, status, code, details) => new ApiError(message, status, { code, ...(details ? { details } : {}) });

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
      /** Instagram posts need no screenshot of the numbers: Meta gives them for this account. */
      autoNumbers: !needsStatShots(req.user, 'instagram', settings),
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
    files: { statShots: uploadedAll(req, 'statShots'), postShot: uploaded(req, 'postShot'), story: uploaded(req, 'story') },
    videoNext: b.videoNext === 'true' || b.videoNext === true,
    noFile: readNoFile(b.noFile, b.noFileNote),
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

/** @route POST /api/v1/partners/me/content/:id/resubmit (multipart { url?, statShots?, postShot? }) */
export const resubmitContent = asyncHandler(async (req, res) => {
  const c = await ownContent(req);
  const settings = await getPartnerSettings();
  await resubmitByPartner(c, { url: req.body?.url, statShots: uploadedAll(req, 'statShots'), postShot: uploaded(req, 'postShot'), settings });
  sendResponse(res, { message: 'Sent again', data: myContent(c.toObject(), await taskLabels([c])) });
});

// ── The video itself, as it left the phone. It arrives in pieces and carries on after a cut (services/mediaLibrary.js). ──

const ownUpload = async (req) => {
  const upload = await MediaUpload.findOne({ _id: req.params.id, uploadedBy: req.user._id, source: 'partner_upload' });
  if (!upload) throw notFound();
  return upload;
};
const uploadView = (upload, received) => ({ _id: upload._id, content: upload.content, name: upload.name, size: upload.size, received, pieceSize: PIECE_BYTES, done: false });

/** @route POST /api/v1/partners/me/content/:id/file { name, size, mime, lastModified? } — starts, or goes on with the same file. */
export const startFile = asyncHandler(async (req, res) => {
  const c = await ownContent(req);
  if (c.format !== 'reel') throw err('Only a video is sent here', 409, 'BAD_STATE');
  const saved = c.file?.mediaFile ? await MediaFile.findById(c.file.mediaFile).select('source').lean() : null;
  if (!partnerMaySendFile(c, saved)) throw err('The team already has this file', 409, 'FILE_SAVED');
  const { name, size, mime, lastModified } = req.body;
  const upload = await openUpload({ content: c._id, name, size, mime, lastModified, uploadedBy: req.user._id, source: 'partner_upload' });
  // One file at a time for each content: another one they started is dropped.
  for (const other of await MediaUpload.find({ content: c._id, uploadedBy: req.user._id, _id: { $ne: upload._id } }).select('_id').lean()) await dropUpload(other._id);
  sendResponse(res, { statusCode: 201, message: 'Upload', data: { ...uploadView(upload, await receivedOf(upload._id)), maxMb: MAX_FILE_MB } });
});

/** @route GET /api/v1/partners/me/uploads/:id */
export const fileState = asyncHandler(async (req, res) => {
  const { upload, received, file } = await uploadState(req.params.id, req.user._id);
  if (!upload && !file) throw notFound();
  sendResponse(res, { message: 'Upload', data: upload ? uploadView(upload, received) : { _id: file._id, done: true } });
});

/** @route PUT /api/v1/partners/me/uploads/:id?offset= (raw bytes) */
export const putFilePiece = asyncHandler(async (req, res) => {
  const upload = await ownUpload(req);
  const { received, file } = await addPiece(upload, Number(req.query.offset), req);
  sendResponse(res, { message: file ? 'We have the original' : 'Piece saved', data: file ? { _id: file._id, done: true, received } : uploadView(upload, received) });
});

/** @route DELETE /api/v1/partners/me/uploads/:id */
export const cancelFile = asyncHandler(async (req, res) => {
  await dropUpload((await ownUpload(req))._id);
  sendResponse(res, { message: 'Upload cancelled' });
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

