// src/controllers/partners/contentAdmin.controller.js
//
// Phase 5, the team's side: content review, deliveries (per campaign / batch), tasks (extend, remind,
// missed, problems), upload tasks, the media library, settings, Meta test and sync, badges.
// Permission `partnerContent`; money (`cash`, `reward`) only with `partnerPayouts` read.
// Contract: docs/partners-hub/plans/phase5-api.md §5.
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import CampaignEntry from '../../models/CampaignEntry.js';
import MediaFile from '../../models/MediaFile.js';
import PartnerCampaign from '../../models/PartnerCampaign.js';
import PartnerContent from '../../models/PartnerContent.js';
import PrBatch from '../../models/PrBatch.js';
import PrRequest from '../../models/PrRequest.js';
import Product from '../../models/Product.js';
import User from '../../models/User.js';
import { inAudience, orderBriefs, partnerRefs } from '../../services/partners/campaigns/index.js';
import { fileViews } from '../../services/mediaCatalog.js';
import { aiAvailable, readContent } from '../../services/partners/content/ai.js';
import { addByAdmin, approveContent, askOriginal, assignOwner, attachFile, cfg, deleteContent, editContent, fileNotNeeded, markFile, markGone, noticeTo, notPartner, rejectContent, reopenContent, requestChanges, taskLabel } from '../../services/partners/content/content.js';
import { contentBadges } from '../../services/partners/content/counts.js';
import { contentProducts } from '../../services/partners/content/products.js';
import { answerProblem, extendByAdmin, loadTask, markMissed, openTasksOf, refreshDelivery, requiredText, backfillDeliveries } from '../../services/partners/content/delivery.js';
import { runMetaSync } from '../../services/partners/content/maintenance.js';
import { igUserId, pageId, graph, MetaError, tokenSet } from '../../services/partners/content/metaClient.js';
import { cardContext, contentCard, contentCards, contentLite, fileRef } from '../../services/partners/content/serialize.js';
import { receiveFiles, streamMedia, uploaded, zipMedia } from '../../services/partners/content/storage.js';
import { parseTaskField } from '../../services/partners/content/tasks.js';
import { canSeePartnerMoney } from '../../services/partners/permissions.js';
import { getPartnerSettings, isPartner } from '../../services/partners/program.js';
import { DAY, same } from '../../services/partners/shared.js';
import { effectiveTabs } from '../../services/partners/view.js';
import { recordAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';


const err = (message, status, code, details) => new ApiError(message, status, { code, ...(details ? { details } : {}) });

const log = (req, action, c, summary) => recordAdminActivity(req, { tab: 'partnerContent', action, resourceType: 'partnerContent', resourceId: c._id, resourceLabel: `${c.platform} ${c.format}`, summary });

/** Multipart middleware for the admin routes. */
export const adminUpload = (fields) => receiveFiles(fields, getPartnerSettings);

const find = async (id) => {
  const c = await PartnerContent.findById(id);
  if (!c) throw err('Content not found', 404, 'NOT_FOUND');
  return c;
};

const cairoDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(d));

const cardOf = async (c) => (await contentCards([c]))[0];

// ── Review ──

const DEFAULT_STATUSES = ['in_review', 'owner_unknown'];

/** @route GET /api/v1/partners/content/review */
export const reviewList = asyncHandler(async (req, res) => {
  const { status, source, format, partner } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const filter = {};
  if (!status) filter.status = { $in: DEFAULT_STATUSES };
  else if (status !== 'all') filter.status = status;
  if (source) filter.source = source;
  if (format) filter.format = format;
  if (partner) filter.partner = partner;
  const [all, counts] = await Promise.all([
    PartnerContent.find(filter).sort({ createdAt: 1 }),
    PartnerContent.aggregate([{ $match: { status: { $in: ['in_review', 'owner_unknown', 'awaiting_partner', 'changes'] } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  const queue = !status || ['in_review', 'owner_unknown'].includes(status);
  if (queue) {
    // stories about to vanish first (soonest), then the oldest
    all.sort((a, b) => {
      const sa = a.format === 'story' && a.expiresAt;
      const sb = b.format === 'story' && b.expiresAt;
      if (sa && sb) return +a.expiresAt - +b.expiresAt;
      if (sa) return -1;
      if (sb) return 1;
      return +a.createdAt - +b.createdAt;
    });
  } else all.sort((a, b) => +b.createdAt - +a.createdAt);
  const rows = await contentCards(all.slice((page - 1) * limit, page * limit));
  const by = Object.fromEntries(counts.map((c) => [c._id, c.n]));
  sendResponse(res, {
    message: 'Review',
    data: { rows, counts: { in_review: by.in_review ?? 0, owner_unknown: by.owner_unknown ?? 0, awaiting_partner: by.awaiting_partner ?? 0, changes: by.changes ?? 0 } },
    pagination: { page, limit, total: all.length, pages: Math.ceil(all.length / limit) },
  });
});

/** The partner's open tasks the content could move to. */
const relinkTasks = async (c) => {
  if (!c.partner) return [];
  const open = await openTasksOf(c.partner, { format: c.format });
  const out = [];
  for (const t of open) out.push({ kind: t.kind, ref: t.parent._id, item: t.doc._id, label: await taskLabel(t.kind, t.parent, t.doc), format: c.format });
  return out;
};

/** @route GET /api/v1/partners/content/:id */
export const getContent = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  const card = await cardOf(c);
  sendResponse(res, { message: 'Content', data: { ...card, history: c.history, tasks: await relinkTasks(c), about: await contentProducts(c, { money: canSeePartnerMoney(req) }) } });
});

/** @route PUT /api/v1/partners/content/:id { stats?, task?, format? } */
export const updateContent = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  await editContent(c, { stats: req.body.stats, task: parseTaskField(req.body.task), format: req.body.format, products: req.body.products });
  log(req, 'update', c, 'Edited a content');
  sendResponse(res, { message: 'Saved', data: await cardOf(c) });
});

const act = (name, fn, summary) =>
  asyncHandler(async (req, res) => {
    const c = await find(req.params.id);
    await fn(c, req);
    log(req, 'update', c, summary);
    sendResponse(res, { message: name, data: await cardOf(c) });
  });

export const approve = act('Approved', async (c, req) => approveContent(c, { by: req.user._id, saveFile: req.body?.saveFile, settings: await getPartnerSettings() }), 'Approved a content');

export const changes = act('Changes requested', (c, req) => requestChanges(c, { by: req.user._id, note: req.body?.note }), 'Asked for changes on a content');

export const reject = act('Rejected', (c, req) => rejectContent(c, { by: req.user._id, note: req.body?.note }), 'Rejected a content');

export const reopen = act('Re-opened', (c, req) => reopenContent(c, { by: req.user._id }), 'Re-opened a content');

export const gone = act('Marked gone', (c, req) => markGone(c, { by: req.user._id }), 'Marked a content as gone');

export const setOwner = act('Owner saved', (c, req) => assignOwner(c, { partnerId: req.body.partner, remember: Boolean(req.body.remember), by: req.user._id }), 'Set the owner of a content');

export const notAPartner = act('Rejected', (c, req) => notPartner(c, { by: req.user._id }), 'Marked a content as not from a partner');

export const askForOriginal = act('Asked', (c) => askOriginal(c), 'Asked a partner for the original video');

export const markContentFile = act('Saved', (c, req) => markFile(c, req.body.mark ?? null), 'Checked a video for a platform mark');

/** @route POST /api/v1/partners/content/:id/ai-read */
export const aiRead = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  const settings = await getPartnerSettings();
  if (!aiAvailable() || !cfg(settings).ai?.enabled) throw err('The AI reader is off', 409, 'AI_OFF');
  if (!c.screenshot) throw err('There is no screenshot to read', 409, 'NO_SCREENSHOT');
  await readContent(c._id, { settings });
  sendResponse(res, { message: 'Read', data: await cardOf(await find(c._id)) });
});

/** @route POST /api/v1/partners/content (multipart) */
export const createContent = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const c = await addByAdmin({
    by: req.user._id,
    partnerId: req.body.partner,
    url: req.body.url,
    platform: req.body.platform,
    format: req.body.format,
    task: parseTaskField(req.body.task),
    files: { screenshot: uploaded(req, 'screenshot'), file: uploaded(req, 'file') },
    settings,
  });
  log(req, 'create', c, 'Added a content');
  sendResponse(res, { statusCode: 201, message: 'Added', data: await cardOf(c) });
});

/** @route DELETE /api/v1/partners/content/:id */
export const removeContent = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  await deleteContent(c);
  log(req, 'delete', c, 'Deleted a content');
  sendResponse(res, { message: 'Deleted' });
});

// ── Files ──

/** @route GET /api/v1/partners/content/files/:id (admin, Range supported, ?download=1) */
export const serveFile = asyncHandler(async (req, res) => {
  // A transfer receipt opens only through its withdrawal, with its own permission.
  const media = await MediaFile.findOne({ _id: req.params.id, kind: { $ne: 'receipt' } });
  if (!media) throw err('File not found', 404, 'NOT_FOUND');
  await streamMedia(req, res, media, { download: req.query.download === '1' });
});

/** @route POST /api/v1/partners/content/:id/file (multipart `file`) and /library/upload (`content` in the body) */
export const uploadFile = asyncHandler(async (req, res) => {
  const c = await find(req.params.id ?? req.body.content);
  const upload = uploaded(req, 'file');
  if (!upload) throw err('Choose a file', 400, 'FILE_REQUIRED');
  if (!['approved', 'in_review', 'changes'].includes(c.status)) throw err('This content cannot take a file now', 409, 'BAD_STATE', { status: c.status });
  await attachFile(c, upload, { by: req.user._id, settings: await getPartnerSettings() });
  log(req, 'update', c, 'Saved a file for a content');
  sendResponse(res, { message: 'Saved', data: await cardOf(await find(c._id)) });
});

/** @route POST /api/v1/partners/content/:id/file/not-needed */
export const noFileNeeded = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  await fileNotNeeded(c, { by: req.user._id });
  log(req, 'update', c, 'Marked a file as not needed');
  sendResponse(res, { message: 'Saved', data: await cardOf(c) });
});

// ── Deliveries ──

const BATCH_FORMAT = { reel: 'ريل', post: 'بوست', stories3: '3 ستوري' };

const BATCH_FORMAT_EN = { reel: 'one reel', post: 'one post', stories3: '3 stories' };

const taskOwner = async (kind, item) => {
  const task = await loadTask(kind, item);
  if (!task) throw err('Task not found', 404, 'NOT_FOUND');
  return task;
};

/** Everyone who could see this campaign / batch (and was not in it): { partner, lastActive }. */
const notJoinedList = async (kind, parent, joinedIds, settings) => {
  const users = await User.find({ 'partner.isPartner': true, _id: { $nin: joinedIds } }).select('name referralCode partner lastActiveAt').lean();
  const tab = kind === 'campaign' ? 'campaigns' : 'pr';
  return users
    .filter((u) => isPartner(u) && effectiveTabs(u, settings)[tab] && (kind === 'batch' || inAudience(parent, u, settings)))
    .map((u) => ({ partner: { _id: u._id, name: u.name, code: u.referralCode ?? null }, lastActive: u.lastActiveAt ?? null }));
};

const groupRows = async ({ kind, parent, money }) => {
  const Model = kind === 'campaign' ? CampaignEntry : PrRequest;
  const key = kind === 'campaign' ? 'campaign' : 'batch';
  const docs = await Model.find({ [key]: parent._id, status: { $in: ['accepted', 'done', 'withdrawn', 'cancelled'] }, delivery: { $ne: null } });
  const live = docs.filter((d) => d.delivery.state !== 'cancelled' && !(d.status === 'withdrawn' && !d.delivery.quit));
  const contentIds = live.flatMap((d) => d.delivery.items);
  const [contents, refs, orders, products] = await Promise.all([
    PartnerContent.find({ _id: { $in: contentIds } }).select('status format url source stats file task').lean(),
    partnerRefs(live.map((d) => d.partner)),
    orderBriefs(live.map((d) => d.order)),
    kind === 'batch' ? Product.find({ _id: { $in: live.map((d) => d.product).filter(Boolean) } }).select('nameAr nameEn name').lean() : [],
  ]);
  void products;
  const rows = live.map((d) => {
    const mine = contents.filter((c) => d.delivery.items.some((id) => same(id, c._id)));
    const counted = mine.filter((c) => c.status !== 'rejected' && d.delivery.anyOf.includes(c.format));
    const approved = mine.filter((c) => c.status === 'approved' || c.status === 'gone');
    const ref = refs.get(String(d.partner));
    return {
      item: d._id,
      partner: ref ? { _id: ref._id, name: ref.name, code: ref.code } : null,
      delivery: { state: d.delivery.state, deliverBy: d.delivery.deliverBy, extension: d.delivery.extension ? { days: d.delivery.extension.days, by: d.delivery.extension.by } : null, problem: d.delivery.problem ?? null, quit: d.delivery.quit ?? null },
      contents: mine.map((c) => ({ _id: c._id, status: c.status, format: c.format, url: c.url })),
      checks: {
        content: counted.length >= d.delivery.count,
        tag: counted.length ? (counted.some((c) => ['meta_ig_tag', 'meta_fb_mention', 'meta_story'].includes(c.source)) ? true : null) : null,
        stats: counted.length > 0 && counted.every((c) => Object.values(c.stats ?? {}).some((v) => v !== null && v !== undefined)),
        file: approved.length > 0 && approved.every((c) => ['saved', 'not_needed'].includes(c.file?.state)),
      },
      order: d.order ? orders.get(String(d.order)) ?? null : null,
      receivedAt: d.receivedAt ?? null,
    };
  });
  const groups = { review: [], done: [], missing: [], notJoined: [] };
  for (const row of rows) {
    if (row.delivery.state === 'done') groups.done.push(row);
    else if (row.delivery.state === 'in_review') groups.review.push(row);
    else groups.missing.push(row);
  }
  void money;
  const joined = await Model.find({ [key]: parent._id }).distinct('partner');
  const settings = await getPartnerSettings();
  groups.notJoined = await notJoinedList(kind, parent, joined, settings);
  return groups;
};

const headOf = async (kind, parent, money, settings, lang = 'ar') => {
  void settings;
  const en = lang === 'en';
  const days = parent.content?.deliverDays ?? 14;
  const deadline = en ? `${days} days from receipt` : `${days} يوم من الاستلام`;
  if (kind === 'campaign') {
    const types = parent.content?.types ?? [];
    const first = parent.reward?.bundle?.[0]?.product ? await Product.findById(parent.reward.bundle[0].product).select('nameAr nameEn name').lean() : null;
    return {
      label: en ? parent.titleEn || parent.titleAr : parent.titleAr || parent.titleEn,
      required: requiredText(types.length ? types : ['reel'], parent.content?.count ?? 1, lang),
      tag: parent.content?.tag ?? '@oxxila.pharma',
      deadline,
      reward: { ...(money ? { cash: parent.reward?.cash ?? 0 } : {}), product: first ? first.nameAr || first.nameEn || first.name : null },
    };
  }
  return {
    label: en ? `Pitch: ${parent.titleEn || parent.titleAr || parent.number}` : `قدّم بفكرة: ${parent.titleAr || parent.number}`,
    required: (en ? BATCH_FORMAT_EN : BATCH_FORMAT)[parent.content?.min] ?? (en ? 'one reel' : 'ريل'),
    tag: parent.content?.tag ?? '@oxxila.pharma',
    deadline,
    reward: { product: en ? 'The product itself' : 'المنتج نفسه' },
  };
};

/** @route GET /api/v1/partners/content/deliveries/tasks */
export const deliveryTasks = asyncHandler(async (req, res) => {
  await backfillDeliveries();
  const [campaigns, batches] = await Promise.all([
    PartnerCampaign.find({ kind: 'content', status: 'running' }).sort({ createdAt: -1 }).lean(),
    PrBatch.find({ status: 'sent' }).sort({ createdAt: -1 }).lean(),
  ]);
  const out = [];
  const row = async (kind, parent) => {
    const g = await groupRows({ kind, parent, money: false });
    const latest = [...g.review, ...g.missing, ...g.done].reduce((m, r) => (r.delivery.deliverBy && +new Date(r.delivery.deliverBy) > m ? +new Date(r.delivery.deliverBy) : m), 0);
    out.push({ kind, ref: parent._id, label: kind === 'campaign' ? parent.titleAr : `قدّم بفكرة: ${parent.titleAr || parent.number}`, status: parent.status, counts: { review: g.review.length, done: g.done.length, missing: g.missing.length, notJoined: g.notJoined.length }, dueAt: latest ? new Date(latest) : null, createdAt: parent.createdAt });
  };
  for (const c of campaigns) await row('campaign', c);
  for (const b of batches) await row('batch', b);
  out.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  sendResponse(res, { message: 'Tasks', data: out.map(({ createdAt, ...rest }) => rest) });
});

/** @route GET /api/v1/partners/content/deliveries?kind=campaign|batch&ref= */
export const deliveries = asyncHandler(async (req, res) => {
  const { kind, ref } = req.query;
  const Parent = kind === 'campaign' ? PartnerCampaign : PrBatch;
  const parent = await Parent.findById(ref).lean();
  if (!parent || (kind === 'campaign' && parent.kind !== 'content')) throw err('Not found', 404, 'NOT_FOUND');
  await backfillDeliveries();
  const money = canSeePartnerMoney(req);
  const settings = await getPartnerSettings();
  const [head, groups] = await Promise.all([headOf(kind, parent, money, settings, req.query.lang === 'en' ? 'en' : 'ar'), groupRows({ kind, parent, money })]);
  sendResponse(res, { message: 'Deliveries', data: { head, groups } });
});

/** @route POST /api/v1/partners/content/tasks/:kind/:item/extend { days, note? } */
export const extendTask = asyncHandler(async (req, res) => {
  const task = await taskOwner(req.params.kind, req.params.item);
  const delivery = await extendByAdmin(task, Number(req.body.days), req.body.note);
  const label = await taskLabel(task.kind, task.parent, task.doc);
  await noticeTo(task.doc.partner, 'extensionAdded', { kind: task.kind, item: String(task.doc._id), days: Number(req.body.days), label, deliverBy: delivery.deliverBy });
  recordAdminActivity(req, { tab: 'partnerContent', action: 'update', resourceType: 'partnerTask', resourceId: task.doc._id, resourceLabel: label, summary: `Added ${req.body.days} days to a delivery` });
  sendResponse(res, { message: 'Extended', data: { state: delivery.state, deliverBy: delivery.deliverBy, extension: delivery.extension } });
});

/** @route POST /api/v1/partners/content/tasks/:kind/:item/remind — sends the "days left" reminder now. */
export const remindTask = asyncHandler(async (req, res) => {
  const task = await taskOwner(req.params.kind, req.params.item);
  const d = await refreshDelivery(task);
  if (!['due', 'late', 'changes'].includes(d.state)) throw err('Nothing to remind about', 409, 'BAD_STATE', { state: d.state });
  if (d.remindedManualAt && cairoDay(d.remindedManualAt) === cairoDay(new Date())) throw err('Already reminded today', 409, 'REMINDED_TODAY');
  d.remindedManualAt = new Date();
  task.doc.markModified('delivery');
  await task.doc.save();
  const label = await taskLabel(task.kind, task.parent, task.doc);
  const days = Math.max(0, Math.ceil((+new Date(d.deliverBy) - Date.now()) / DAY));
  await noticeTo(task.doc.partner, 'deliveryReminder', { kind: task.kind, item: String(task.doc._id), label, daysLeft: days }, (l) => ({ title: label || (l === 'en' ? 'your delivery' : 'تسليمك'), deliverBy: d.deliverBy, daysLeft: days }));
  sendResponse(res, { message: 'Reminded', data: { ok: true } });
});

/** @route POST /api/v1/partners/content/tasks/:kind/:item/missed */
export const missedTask = asyncHandler(async (req, res) => {
  const task = await taskOwner(req.params.kind, req.params.item);
  const d = await markMissed(task);
  sendResponse(res, { message: 'Marked as missed', data: { state: d.state } });
});

/** @route POST /api/v1/partners/content/tasks/:kind/:item/problem { action: resend|cancel, note } */
export const answerTaskProblem = asyncHandler(async (req, res) => {
  const task = await taskOwner(req.params.kind, req.params.item);
  const d = await answerProblem(task, { action: req.body.action, note: req.body.note, by: req.user._id });
  const label = await taskLabel(task.kind, task.parent, task.doc);
  await noticeTo(task.doc.partner, 'problemAnswered', { kind: task.kind, item: String(task.doc._id), action: req.body.action, note: d.problem.answerNote, label }, (l) => ({ title: label || (l === 'en' ? 'your task' : 'المهمة'), action: req.body.action, note: d.problem.answerNote }));
  recordAdminActivity(req, { tab: 'partnerContent', action: 'update', resourceType: 'partnerTask', resourceId: task.doc._id, resourceLabel: label, summary: `Answered a product problem (${req.body.action})` });
  sendResponse(res, { message: 'Answered', data: { state: d.state, problem: d.problem } });
});

/** @route GET /api/v1/partners/content/problems?state=open|all */
export const problems = asyncHandler(async (req, res) => {
  const match = req.query.state === 'all' ? { 'delivery.problem': { $ne: null } } : { 'delivery.problem.state': 'open' };
  const [entries, requests] = await Promise.all([CampaignEntry.find(match).lean(), PrRequest.find(match).lean()]);
  const campaigns = await PartnerCampaign.find({ _id: { $in: entries.map((e) => e.campaign) } }).select('titleAr reward').lean();
  const batches = await PrBatch.find({ _id: { $in: requests.map((r) => r.batch) } }).select('number titleAr').lean();
  const refs = await partnerRefs([...entries, ...requests].map((d) => d.partner));
  const products = await Product.find({ _id: { $in: [...requests.map((r) => r.product), ...campaigns.map((c) => c.reward?.bundle?.[0]?.product)].filter(Boolean) } }).select('nameAr nameEn name').lean();
  const pname = (id) => {
    const p = products.find((x) => same(x._id, id));
    return p ? p.nameAr || p.nameEn || p.name : null;
  };
  const rows = [
    ...entries.map((e) => {
      const c = campaigns.find((x) => same(x._id, e.campaign));
      return { kind: 'campaign', item: e._id, partner: refs.get(String(e.partner)), product: pname(c?.reward?.bundle?.[0]?.product), problem: e.delivery.problem, label: c?.titleAr ?? '', at: e.delivery.problem.at };
    }),
    ...requests.map((r) => {
      const b = batches.find((x) => same(x._id, r.batch));
      return { kind: 'batch', item: r._id, partner: refs.get(String(r.partner)), product: pname(r.product), problem: r.delivery.problem, label: `قدّم بفكرة: ${b?.titleAr || b?.number || ''} · ${pname(r.product) ?? ''}`.trim(), at: r.delivery.problem.at };
    }),
  ].sort((a, b) => +new Date(b.at) - +new Date(a.at));
  const problemPhoto = (p) => (p?.photo ? { _id: p.photo, url: `/api/v1/partners/content/files/${p.photo}` } : null);
  sendResponse(res, { message: 'Problems', data: rows.map(({ at, ...r }) => ({ ...r, problem: { ...r.problem, photo: problemPhoto(r.problem) } })) });
});

// ── Uploads and library ──

const folderKeyOf = (c) => (c.task?.kind && c.task.kind !== 'none' ? `${c.task.kind}:${c.task.ref}` : 'none');

/** Labels for folder keys of the "by task" view. */
const folderLabels = async (keys) => {
  const out = new Map();
  const campaignIds = keys.filter((k) => k.startsWith('campaign:')).map((k) => k.split(':')[1]);
  const batchIds = keys.filter((k) => k.startsWith('batch:')).map((k) => k.split(':')[1]);
  const [camps, batches] = await Promise.all([
    campaignIds.length ? PartnerCampaign.find({ _id: { $in: campaignIds } }).select('titleAr').lean() : [],
    batchIds.length ? PrBatch.find({ _id: { $in: batchIds } }).select('number titleAr').lean() : [],
  ]);
  out.set('none', 'من غير حملة');
  for (const c of camps) out.set(`campaign:${c._id}`, c.titleAr);
  for (const b of batches) out.set(`batch:${b._id}`, `قدّم بفكرة: ${b.titleAr || b.number}`);
  return out;
};

const uploadRow = (card, label, extra = {}) => ({ content: contentLite(card), folderLabel: label, since: card.file?.taskAt ?? card.createdAt, storyVanishAt: card.format === 'story' ? card.expiresAt : null, ...extra });

/** @route GET /api/v1/partners/content/uploads */
export const uploads = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const since = new Date(Date.now() - 8 * DAY);
  const rows = await PartnerContent.find({ $or: [{ 'file.state': 'task' }, { 'file.taskAt': { $gte: since } }] }).sort({ 'file.taskAt': 1 });
  const ctx = await cardContext(rows);
  const labels = await folderLabels([...new Set(rows.map(folderKeyOf))]);
  const today = cairoDay(new Date());
  const cards = new Map(rows.map((c) => [String(c._id), contentCard(c, ctx)]));
  const lab = (c) => labels.get(folderKeyOf(c)) ?? '';
  const todo = rows.filter((c) => c.file.state === 'task');
  const saved = rows.filter((c) => c.file.state === 'saved' && c.file.mediaFile);
  const media = await MediaFile.find({ _id: { $in: saved.map((c) => c.file.mediaFile) } }).select('createdAt uploadedBy').lean();
  const uploaders = await User.find({ _id: { $in: media.map((m) => m.uploadedBy).filter(Boolean) } }).select('name').lean();
  const doneToday = saved
    .map((c) => ({ c, m: media.find((x) => same(x._id, c.file.mediaFile)) }))
    .filter(({ m }) => m && cairoDay(m.createdAt) === today)
    .map(({ c, m }) => uploadRow(cards.get(String(c._id)), lab(c), { uploadedBy: uploaders.find((u) => same(u._id, m.uploadedBy))?.name ?? null, uploadedAt: m.createdAt }));
  const days = [];
  for (let i = 0; i < 7; i += 1) {
    const day = cairoDay(Date.now() - i * DAY);
    const onDay = rows.filter((c) => c.file.taskAt && cairoDay(c.file.taskAt) === day);
    const missing = onDay.filter((c) => c.file.state === 'task').length;
    days.push({ day, missing, total: onDay.length, allDone: onDay.length > 0 && missing === 0 });
  }
  sendResponse(res, {
    message: 'Uploads',
    data: {
      today: todo.filter((c) => cairoDay(c.file.taskAt ?? c.createdAt) >= today).map((c) => uploadRow(cards.get(String(c._id)), lab(c))),
      late: todo.filter((c) => cairoDay(c.file.taskAt ?? c.createdAt) < today).map((c) => uploadRow(cards.get(String(c._id)), lab(c))),
      doneToday,
      days,
      reminder: { hour: cfg(settings).uploadReminderHour ?? 10 },
    },
  });
});

const BY = ['task', 'partner', 'day'];

const mediaKey = {
  task: { $cond: [{ $eq: ['$task.kind', 'none'] }, 'none', { $concat: ['$task.kind', ':', { $toString: '$task.ref' }] }] },
  partner: { $toString: '$partner' },
  day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Africa/Cairo' } },
};

const missingKey = {
  task: { $cond: [{ $eq: ['$task.kind', 'none'] }, 'none', { $concat: ['$task.kind', ':', { $toString: '$task.ref' }] }] },
  partner: { $toString: '$partner' },
  day: { $dateToString: { format: '%Y-%m-%d', date: { $ifNull: ['$file.taskAt', '$createdAt'] }, timezone: 'Africa/Cairo' } },
};

const byOf = (req) => (BY.includes(req.query.by) ? req.query.by : 'task');

const folderLabelsFor = async (by, keys) => {
  if (by === 'task') return folderLabels(keys);
  if (by === 'partner') {
    const users = await User.find({ _id: { $in: keys.filter((k) => mongoose.isValidObjectId(k)) } }).select('name').lean();
    return new Map(users.map((u) => [String(u._id), u.name]));
  }
  return new Map(keys.map((k) => [k, k]));
};

/** @route GET /api/v1/partners/content/library?by=task|partner|day */
export const library = asyncHandler(async (req, res) => {
  const by = byOf(req);
  // Every partner has a folder from the start, before anything of theirs is uploaded.
  const [files, missing, partners] = await Promise.all([
    MediaFile.aggregate([{ $match: { kind: 'content' } }, { $group: { _id: mediaKey[by], count: { $sum: 1 }, last: { $max: '$createdAt' } } }]),
    PartnerContent.aggregate([{ $match: { 'file.state': 'task' } }, { $group: { _id: missingKey[by], count: { $sum: 1 } } }]),
    by === 'partner' ? User.find({ 'partner.isPartner': true }).select('_id').lean() : [],
  ]);
  const keys = [...new Set([...files.map((f) => f._id), ...missing.map((m) => m._id), ...partners.map((p) => String(p._id))].filter((k) => k !== null && k !== undefined && k !== 'null'))];
  const labels = await folderLabelsFor(by, keys);
  const folders = keys
    .map((key) => ({ key, label: labels.get(key) ?? key, count: files.find((f) => f._id === key)?.count ?? 0, missing: missing.find((m) => m._id === key)?.count ?? 0, last: files.find((f) => f._id === key)?.last ?? null }))
    .sort((a, b) => +new Date(b.last ?? 0) - +new Date(a.last ?? 0) || a.label.localeCompare(b.label, 'ar'));
  sendResponse(res, { message: 'Library', data: { folders, totals: { files: folders.reduce((n, f) => n + f.count, 0), missing: folders.reduce((n, f) => n + f.missing, 0) } } });
});

const folderMatch = (by, key) => {
  const expr = (path) => ({ $expr: { $eq: [path, key] } });
  return { files: { kind: 'content', ...expr(mediaKey[by]) }, missing: { 'file.state': 'task', ...expr(missingKey[by]) } };
};

/** @route GET /api/v1/partners/content/library/folder?by=&key=&page */
export const libraryFolder = asyncHandler(async (req, res) => {
  const by = byOf(req);
  const key = String(req.query.key ?? '');
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = 40;
  const match = folderMatch(by, key);
  const [files, total, missingRows] = await Promise.all([
    MediaFile.aggregate([{ $match: match.files }, { $sort: { createdAt: -1 } }, { $skip: (page - 1) * limit }, { $limit: limit }]),
    MediaFile.aggregate([{ $match: match.files }, { $count: 'n' }]),
    PartnerContent.aggregate([{ $match: match.missing }, { $sort: { createdAt: 1 } }]),
  ]);
  const missingDocs = missingRows.map((r) => PartnerContent.hydrate(r));
  const ctx = await cardContext(missingDocs);
  const labels = await folderLabelsFor(by, [key]);
  sendResponse(res, {
    message: 'Folder',
    data: {
      label: labels.get(key) ?? key,
      files: await fileViews(files),
      missing: missingDocs.map((c) => contentLite(contentCard(c, ctx))),
    },
    pagination: { page, limit, total: total[0]?.n ?? 0, pages: Math.ceil((total[0]?.n ?? 0) / limit) },
  });
});

/** @route GET /api/v1/partners/content/library/folder/zip?by=&key= */
export const libraryZip = asyncHandler(async (req, res) => {
  const by = byOf(req);
  const key = String(req.query.key ?? '');
  const files = await MediaFile.aggregate([{ $match: folderMatch(by, key).files }, { $sort: { createdAt: 1 } }]);
  if (!files.length) throw err('This folder has no files', 404, 'NOT_FOUND');
  const users = await User.find({ _id: { $in: files.map((f) => f.partner).filter(Boolean) } }).select('name').lean();
  const labels = await folderLabelsFor(by, [key]);
  const clean = (s) => String(s || '').replace(/[^\w\u0600-\u06FF.-]+/g, '_').slice(0, 40);
  const items = files.map((f) => ({ media: f, name: `${clean(users.find((u) => same(u._id, f.partner))?.name ?? 'partner')}-${String(f._id).slice(-6)}${f.path.slice(f.path.lastIndexOf('.'))}` }));
  await zipMedia(res, items, clean(labels.get(key) ?? 'folder') || 'folder');
});

// ── Settings, Meta, badges ──

const settingsView = (settings) => {
  const c = settings.partnersHub?.content?.toObject?.() ?? settings.partnersHub?.content ?? {};
  return {
    ...c,
    ai: { ...(c.ai ?? {}), available: aiAvailable() },
    meta: { ...(c.meta ?? {}), tokenSet: tokenSet(), igUser: igUserId(), page: pageId() },
  };
};

/** @route GET /api/v1/partners/content/settings */
export const getContentSettings = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Settings', data: settingsView(await getPartnerSettings()) });
});

const NUMBERS = { autoConfirmHours: [1, 240], reminderDays: [0, 30], extendDays: [1, 30], uploadReminderHour: [0, 23], storyReminderHours: [1, 23] };

const LIMITS = { videoMb: [1, 2000], imageMb: [1, 100], screenshotMb: [1, 100], minFreeGb: [0, 1000] };

/** @route PUT /api/v1/partners/content/settings */
export const saveContentSettings = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const b = req.body ?? {};
  const set = (path, value) => settings.set(`partnersHub.content.${path}`, value);
  const bad = (what) => err(`${what} is not valid`, 400, 'BAD_VALUE', { field: what });
  for (const key of ['enabled', 'igTags', 'fbMentions', 'stories']) {
    if (b.meta?.[key] !== undefined) {
      if (typeof b.meta[key] !== 'boolean') throw bad(`meta.${key}`);
      set(`meta.${key}`, b.meta[key]);
    }
  }
  if (b.ai?.enabled !== undefined) {
    if (typeof b.ai.enabled !== 'boolean') throw bad('ai.enabled');
    set('ai.enabled', b.ai.enabled);
  }
  if (b.ai?.model !== undefined) {
    if (!/^[\w.-]{3,60}$/.test(String(b.ai.model))) throw bad('ai.model');
    set('ai.model', String(b.ai.model));
  }
  for (const [key, [min, max]] of Object.entries(NUMBERS)) {
    if (b[key] === undefined) continue;
    const n = Number(b[key]);
    if (!Number.isInteger(n) || n < min || n > max) throw bad(key);
    set(key, n);
  }
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    if (b.limits?.[key] === undefined) continue;
    const n = Number(b.limits[key]);
    if (!Number.isFinite(n) || n < min || n > max) throw bad(`limits.${key}`);
    set(`limits.${key}`, n);
  }
  settings.updatedBy = req.user._id;
  await settings.save();
  recordAdminActivity(req, { tab: 'partnerContent', action: 'update', resourceType: 'partnerContentSettings', resourceId: settings._id, resourceLabel: 'Content settings', summary: 'Changed the content and Meta settings' });
  sendResponse(res, { message: 'Saved', data: settingsView(settings) });
});

/** @route POST /api/v1/partners/content/meta/test — read-only calls. */
export const metaTest = asyncHandler(async (req, res) => {
  if (!tokenSet()) return sendResponse(res, { message: 'Meta test', data: { ok: false, account: null, tagsVisible: 0, error: 'META_SYSTEM_TOKEN is not set' } });
  try {
    const account = await graph(igUserId(), { fields: 'username,followers_count' });
    const tags = await graph(`${igUserId()}/tags`, { fields: 'id', limit: 50 });
    return sendResponse(res, { message: 'Meta test', data: { ok: true, account: { username: account.username, followers: account.followers_count ?? null }, tagsVisible: (tags.data ?? []).length } });
  } catch (error) {
    return sendResponse(res, { message: 'Meta test', data: { ok: false, account: null, tagsVisible: 0, error: error instanceof MetaError ? `${error.code}: ${error.message}` : String(error.message) } });
  }
});

/** @route POST /api/v1/partners/content/meta/sync — runs the Instagram tags job now. */
export const metaSync = asyncHandler(async (req, res) => {
  const settings = await getPartnerSettings();
  const meta = cfg(settings).meta ?? {};
  if (!tokenSet()) throw err('Meta token is not set', 409, 'META_NO_TOKEN');
  if (!meta.enabled || !meta.igTags) throw err('Turn on Meta and Instagram tags first', 409, 'META_OFF');
  try {
    const r = await runMetaSync();
    sendResponse(res, { message: 'Synced', data: { found: r.found, new: r.new, updated: r.updated } });
  } catch (error) {
    throw error instanceof MetaError ? err(`Meta: ${error.message}`, 502, 'META_ERROR', { code: error.code }) : error;
  }
});

/** @route GET /api/v1/partners/content/badges */
/** @route GET /api/v1/partners/content/partners?q= — light search for the owner picker (no money). */
export const searchPartners = asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  if (!q) return sendResponse(res, { message: 'Partners', data: [] });
  const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const rows = await User.find({ 'partner.isPartner': true, $or: [{ name: rx }, { email: rx }, { referralCode: rx }, { 'partner.instagram': rx }] })
    .select('name referralCode partner.instagram')
    .limit(8)
    .lean();
  return sendResponse(res, { message: 'Partners', data: rows.map((u) => ({ _id: u._id, name: u.name, code: u.referralCode ?? null, instagram: u.partner?.instagram || null })) });
});

export const badges = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Badges', data: await contentBadges() });
});
