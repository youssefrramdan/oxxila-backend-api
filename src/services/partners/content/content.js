// src/services/partners/content/content.js
//
// Everything that happens to one content (PartnerContent): a partner sends a link or a story, Meta
// finds a post, the team reviews it, a file is saved, a task is linked or moved. The task side
// (state, money, deadlines) is delivery.js; this file calls `refreshDelivery` after every change.
// Contract: docs/partners-hub/plans/phase5-api.md §1.1, §2, §3.
import mongoose from 'mongoose';
import logger from '../../../config/logger.js';
import CampaignEntry from '../../../models/CampaignEntry.js';
import MediaFile from '../../../models/MediaFile.js';
import PartnerContent, { NO_FILE_REASONS } from '../../../models/PartnerContent.js';
import PartnerSocialLink from '../../../models/PartnerSocialLink.js';
import PrRequest from '../../../models/PrRequest.js';
import Product from '../../../models/Product.js';
import User from '../../../models/User.js';
import { userHasPermission } from '../../../utils/adminRole.js';
import ApiError from '../../../utils/apiError.js';
import sendEmail from '../../../utils/email.js';
import { teamNoteEmail } from '../../../utils/emailTemplates/partnerTemplates.js';
import { tell } from '../campaigns/index.js';
import { HOUR, same } from '../shared.js';
import { OPEN_STATES, autoConfirmTask, ensureDelivery, formatAllowed, isOpen, loadTask, onReceived, openTasksOf, refreshDelivery } from './delivery.js';
import { parseLink, normalizeHandle, resolveFormat } from './manual.js';
import { applyAccount, readAccount } from './metaAccount.js';
import { tokenSet } from './metaClient.js';
import { saveFromMeta } from './metaFiles.js';
import { mergeStats } from './stats.js';
import { copyMedia, discardUploads, isVideo, removeMedia, saveUpload } from './storage.js';

const err = (message, status, code, details) => new ApiError(message, status, { code, ...(details ? { details } : {}) });
export const cfg = (settings) => settings?.partnersHub?.content ?? {};

// ── Labels and notices ──

/** "قدّم بفكرة: عرض الشتا · سيروم فيتامين سي" / the campaign title. */
export const taskLabel = async (kind, parent, doc = null) => {
  if (kind === 'campaign') return parent?.titleAr || '';
  const product = doc?.product ? await Product.findById(doc.product).select('nameAr nameEn name').lean() : null;
  return [`قدّم بفكرة: ${parent?.titleAr || parent?.number || ''}`, product?.nameAr || product?.nameEn || product?.name].filter(Boolean).join(' · ');
};

const partnerTitle = (label, l) => label || (l === 'en' ? 'your task' : 'المهمة');

/** Bell + email to the partner about a task or a content. Never throws. */
export const noticeTo = (partnerId, type, params = {}, mail = () => ({})) => tell(partnerId, type, { params, mail: (l) => mail(l) });

/** Email the team members who can update content (upload reminder, new problem, story vanishing), or who hold another permission. */
export const notifyTeam = async (subject, lines, { path = '/partners/content', permission = 'partnerContent' } = {}) => {
  try {
    const admins = await User.find({ role: 'admin' }).populate('adminRole', 'slug isSystem permissions').select('name email adminRole').lean();
    const to = admins.filter((a) => a.email && userHasPermission(a, permission, 'update'));
    for (const a of to) {
      try {
        await sendEmail({ email: a.email, ...teamNoteEmail({ name: a.name, subject, lines, path }) });
      } catch (error) {
        logger.error(`Team email failed: ${error.message}`);
      }
    }
    return to.length;
  } catch (error) {
    logger.error(`Team notice failed: ${error.message}`);
    return 0;
  }
};

/** Meta went down: tell partners with open tasks once. */
export const notifyMetaDown = async () => {
  const [a, b] = await Promise.all([CampaignEntry.distinct('partner', { 'delivery.state': { $in: OPEN_STATES } }), PrRequest.distinct('partner', { 'delivery.state': { $in: OPEN_STATES } })]);
  const ids = [...new Set([...a, ...b].map(String))];
  for (const id of ids) await noticeTo(id, 'metaDown');
  return ids.length;
};

/** Found by Meta and under no task (or nobody's): it waits in «من غير مهمة», not in the review. */
/** Already in the library with no owner: nothing is left to do about it, and «ignore» never takes it out. */
export const KEPT_UNOWNED = { status: 'owner_unknown', 'file.state': 'saved' };
export const LOOSE = { $or: [{ status: 'owner_unknown' }, { status: 'in_review', source: /^meta_/, 'task.kind': 'none' }] };
/** What the review page holds: everything sent for a task, or sent by the partner. */
export const TO_REVIEW = { status: 'in_review', $nor: [{ source: /^meta_/, 'task.kind': 'none' }] };

const addHistory = (c, status, by = null, note = '') => {
  c.history.push({ status, at: new Date(), by, note: String(note || '').slice(0, 300) });
  if (c.history.length > 30) c.history.splice(0, c.history.length - 30);
};

// ── Owners ──

const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** How an account is remembered: the Instagram username, or the number Facebook gives the author. */
export const accountKey = (platform, raw) => (platform === 'instagram' ? normalizeHandle(raw) : String(raw ?? '').trim().toLowerCase());

/** The active partner behind an Instagram username / Facebook author id, or null. */
export const ownerOf = async (platform, raw) => {
  const key = accountKey(platform, raw);
  if (!key) return null;
  const link = await PartnerSocialLink.findOne({ platform, key }).lean();
  if (link) {
    const user = await User.findById(link.partner).select('name email partner referralCode').lean();
    if (user?.partner?.isPartner) return user;
  }
  if (platform === 'instagram') {
    const rx = new RegExp(`(^|[/@])${escapeRx(key)}/?([?#].*)?$`, 'i');
    return User.findOne({ 'partner.isPartner': true, 'partner.instagram': rx }).select('name email partner referralCode').lean();
  }
  return null;
};

// ── Task links ──

/** Put the content under a task (callers validate). `push` = count it as delivered now. */
export const linkToTask = async (c, task, { match = 'none', push = true, now = new Date() } = {}) => {
  const delivery = await ensureDelivery(task);
  c.task = { kind: task.kind, ref: task.parent._id, item: task.doc._id };
  c.match = match;
  if (push && !delivery.items.some((id) => same(id, c._id))) {
    c.late = Boolean(delivery.deliverBy && +now > +new Date(delivery.deliverBy));
    delivery.items.push(c._id);
    task.doc.markModified('delivery');
    await task.doc.save();
  }
};

/** Take the content out of its task (its delivery is refreshed). */
export const unlinkFromTask = async (c) => {
  if (c.task?.kind && c.task.kind !== 'none' && c.task.item) {
    const task = await loadTask(c.task.kind, c.task.item);
    if (task?.doc?.delivery) {
      task.doc.delivery.items = task.doc.delivery.items.filter((id) => !same(id, c._id));
      task.doc.markModified('delivery');
      await task.doc.save();
      await refreshDelivery(task);
    }
  }
  c.task = { kind: 'none', ref: null, item: null };
  c.match = 'none';
};

/** Refresh the task this content belongs to (state, money). */
export const refreshTaskOf = async (c) => {
  if (!c.task?.item || c.task.kind === 'none') return null;
  const task = await loadTask(c.task.kind, c.task.item);
  return task ? refreshDelivery(task) : null;
};

/** A free content was approved (or lost approval): recount the partner's challenges. */
const recountChallenges = async (c) => {
  if (!c.partner || c.task?.kind !== 'none') return;
  try {
    const { evaluatePartner } = await import('../program.js');
    await evaluatePartner(c.partner);
  } catch (error) {
    logger.error(`Challenge recount failed: ${error.message}`);
  }
};

// ── Adding ──

/** Resolve the `task` field of a partner's form: a task { kind, doc, parent }, or null for "free". */
export const resolveTask = async (partnerId, taskField, format) => {
  if (taskField === 'none') return null;
  if (taskField && typeof taskField === 'object') {
    const task = await loadTask(taskField.kind, taskField.item, { partnerId });
    // Posting before pressing «وصلني» means the product arrived: start the deadline now.
    if (task?.doc.delivery?.state === 'waiting_product' && formatAllowed(task.doc.delivery, format)) await onReceived(task);
    if (!task?.doc.delivery || !isOpen(task.doc.delivery) || !formatAllowed(task.doc.delivery, format)) throw err('This task is not open for this kind of content', 409, 'TASK_NOT_OPEN');
    return task;
  }
  const [first] = await openTasksOf(partnerId, { format });
  return first ? { kind: first.kind, doc: first.doc, parent: first.parent } : null;
};

export const igTagsOn = (settings) => Boolean(cfg(settings).meta?.enabled && cfg(settings).meta?.igTags && tokenSet());

/**
 * Meta found this post before the partner sent it: nobody decided on it, it is under no task, and it is theirs or
 * nobody's yet. Sending the link fills that one instead of being refused as a duplicate.
 */
export const canAdopt = (found, partnerId) =>
  String(found.source).startsWith('meta_') && ['owner_unknown', 'awaiting_partner', 'in_review'].includes(found.status) && (!found.partner || same(found.partner, partnerId)) && !(found.status === 'in_review' && found.task?.kind && found.task.kind !== 'none');

/** Duplicate check; throws 409 DUPLICATE_LINK. `exceptId` lets a resubmit keep its own link. */
const assertNew = async (parsed, partnerId, exceptId = null) => {
  const or = [{ url: parsed.url }];
  if (parsed.externalId) or.push({ platform: parsed.platform, externalId: parsed.externalId });
  const found = await PartnerContent.findOne({ $or: or, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select('status partner').lean();
  if (found) throw err('This link was already sent', 409, 'DUPLICATE_LINK', { status: found.status, mine: Boolean(found.partner) && same(found.partner, partnerId) });
};

/** Must this partner send a screen of the numbers? Not for an Instagram account whose views Meta gives us. */
export const needsStatShots = (user, platform, settings) => !(platform === 'instagram' && igTagsOn(settings) && user.partner?.metaViews === true);

export const MAX_STAT_SHOTS = 4;

/** The partner sends the file itself for every story, and for the video of a task. A picture or a free post may go without. */
export const mustSendFile = (format, task) => format === 'story' || (format === 'reel' && Boolean(task));

/** «الملف مش معايا»: { reason, note, at }, or null when they did not say so. */
export const readNoFile = (reason, note) => {
  if (!reason) return null;
  if (!NO_FILE_REASONS.includes(reason)) throw err('Choose why the file is not with you', 400, 'BAD_REQUEST');
  const text = String(note ?? '').trim().slice(0, 300);
  if (reason === 'other' && text.length < 3) throw err('Write why the file is not with you', 400, 'NOTE_REQUIRED');
  return { reason, note: text, at: new Date() };
};

/**
 * A partner adds a post (type 'post': a link) or a story (its file and/or a screenshot).
 * `files`: { statShots: [], postShot, story } temp uploads. `videoNext`: the original video follows in pieces; `noFile`: why it does not. Returns the new content. Throws 400/409 with codes.
 */
export const addByPartner = async ({ user, type, url, platform, format, task: taskField, files = {}, videoNext = false, noFile = null, settings }) => {
  const limits = cfg(settings).limits ?? {};
  let parsed = null;
  let fmt;
  let plat;
  if (type === 'story') {
    fmt = 'story';
    if (url) {
      parsed = parseLink(url);
      if (!parsed.ok) throw err('This link is not valid', 400, 'BAD_LINK');
    }
    plat = parsed?.platform ?? (['instagram', 'facebook', 'tiktok', 'other'].includes(platform) ? platform : 'instagram');
    if (!files.story && !noFile) throw err('Send the story file', 400, 'FILE_REQUIRED');
    if (!files.story && !files.statShots?.length) throw err('Send a screenshot of the numbers', 400, 'SCREENSHOT_REQUIRED');
  } else {
    parsed = parseLink(url);
    if (!parsed.ok) throw err('This link is not valid', 400, 'BAD_LINK');
    fmt = resolveFormat(parsed, format);
    plat = parsed.platform;
    // How the post looks to people, from their own phone: the team decides on it, and it stays with us if the post goes.
    if (!files.postShot) throw err('Add a screenshot of the post', 400, 'POST_SHOT');
    if (!files.statShots?.length && needsStatShots(user, plat, settings)) throw err('Add a screenshot of the numbers', 400, 'SCREENSHOT_REQUIRED');
  }
  const found = parsed ? await PartnerContent.findOne({ $or: [{ url: parsed.url }, ...(parsed.externalId ? [{ platform: parsed.platform, externalId: parsed.externalId }] : [])] }) : null;
  if (found && !canAdopt(found, user._id)) await assertNew(parsed, user._id);
  if (found) fmt = found.format;
  const task = await resolveTask(user._id, taskField, fmt);
  if (fmt === 'reel' && mustSendFile(fmt, task) && !videoNext && !noFile) throw err('Send the original video', 400, 'FILE_REQUIRED');

  const _id = found?._id ?? new mongoose.Types.ObjectId();
  const oldShot = found?.postShot ?? null;
  const saved = [];
  try {
    const taskRef = task ? { kind: task.kind, ref: task.parent._id } : { kind: 'none' };
    const base = { content: _id, partner: user._id, task: taskRef, uploadedBy: user._id, source: 'partner_upload', limits };
    const statShots = [];
    for (const shot of (files.statShots ?? []).slice(0, MAX_STAT_SHOTS)) {
      const media = await saveUpload(shot, { ...base, kind: 'screenshot' });
      saved.push(media._id);
      statShots.push(media._id);
    }
    const postShot = files.postShot ? await saveUpload(files.postShot, { ...base, kind: 'screenshot' }) : null;
    if (postShot) saved.push(postShot._id);
    const storyFile = files.story ? await saveUpload(files.story, { ...base, kind: 'story' }) : null;
    if (storyFile) saved.push(storyFile._id);
    const now = new Date();
    const c =
      found ??
      new PartnerContent({
        _id,
        platform: plat,
        format: fmt,
        url: parsed?.url ?? null,
        externalId: parsed?.externalId ?? null,
        source: 'partner_link',
        authorHandle: parsed?.handle ? `@${parsed.handle}` : null,
        postedAt: fmt === 'story' ? now : null,
        expiresAt: fmt === 'story' ? new Date(+now + 24 * HOUR) : null,
      });
    c.partner = user._id;
    c.status = 'in_review';
    c.statShots = statShots;
    if (postShot) c.postShot = postShot._id;
    if (storyFile) c.storyFile = storyFile._id;
    if (fmt !== 'post' && !storyFile) c.file = fileWith(c, { expectedAt: fmt === 'reel' && videoNext ? now : null, noFile: videoNext ? null : noFile });
    if (found) {
      c.task = { kind: 'none', ref: null, item: null };
      c.match = 'none';
    }
    addHistory(c, 'in_review', user._id);
    if (task) await linkToTask(c, task, { match: 'none', push: true, now });
    await c.save();
    if (postShot && oldShot) await removeMedia([oldShot]).catch(() => {});
    if (task) await refreshDelivery(task);
    if (storyFile) await keepStory(c, settings);
    if (plat === 'instagram' && parsed && igTagsOn(settings) && fmt !== 'story') void lookUp(c._id, { settings });
    return c;
  } catch (error) {
    if (saved.length) await removeMedia(saved).catch(() => {});
    if (error?.code === 11000) throw err('This link was already sent', 409, 'DUPLICATE_LINK', { status: 'in_review', mine: true });
    throw error;
  } finally {
    discardUploads({ files: Object.fromEntries(Object.entries(files).filter(([, f]) => f).map(([k, f]) => [k, [f].flat()])) });
  }
};

/** The story the partner sent goes to their folder at once (a copy: the sent one stays with the delivery). */
const keepStory = async (c, settings) => {
  const media = await copyStoryFile(c, settings);
  if (!media) return;
  c.file = fileWith(c, { state: 'saved', mediaFile: media._id });
  await c.save();
};

/** Ask Meta about one Instagram post now: its numbers, a still and the video itself. Never throws. */
export const lookUp = async (contentId, { settings, call } = {}) => {
  try {
    const c = await PartnerContent.findById(contentId);
    if (!c || c.platform !== 'instagram' || c.format === 'story') return null;
    const user = c.partner ? await User.findById(c.partner).select('partner.instagram').lean() : null;
    const account = await readAccount(normalizeHandle(c.authorHandle) || user?.partner?.instagram, call ? { call } : {});
    applyAccount(c, account);
    await c.save();
    if (c.partner && account.state !== 'no_handle') {
      const { rememberViews } = await import('./metaInstagram.js');
      await rememberViews(c.partner, account);
    }
    await saveFromMeta(c._id, settings);
    return c;
  } catch (error) {
    logger.error(`Meta could not be asked about content ${contentId}: ${error.message}`);
    return null;
  }
};

// ── Found by Meta ──

/** Decide the first state of content whose owner is (maybe) known: contract §1.1. Saves nothing for new docs. */
export const placeFound = async (c, { by = null } = {}) => {
  if (!c.partner) {
    c.status = 'owner_unknown';
    addHistory(c, 'owner_unknown', by);
    return c;
  }
  const open = await openTasksOf(c.partner, { format: c.format });
  const newest = open[0];
  if (newest) {
    c.status = 'awaiting_partner';
    c.task = { kind: newest.kind, ref: newest.parent._id, item: newest.doc._id };
    c.match = 'suggested';
    addHistory(c, 'awaiting_partner', by);
    const label = await taskLabel(newest.kind, newest.parent, newest.doc);
    // The partner's «هو ده؟» message goes out after the content is saved (needs its id).
    c.$locals.notifyFound = { label };
  } else {
    c.status = 'in_review';
    c.task = { kind: 'none', ref: null, item: null };
    c.match = 'none';
    addHistory(c, 'in_review', by);
  }
  return c;
};

const sendFoundNotice = async (c) => {
  const found = c.$locals?.notifyFound;
  if (!found || !c.partner) return;
  await noticeTo(c.partner, 'contentFound', { contentId: String(c._id), format: c.format, label: found.label }, (l) => ({ title: partnerTitle(found.label, l), format: c.format }));
};

/**
 * Meta (or a mock) found a post. data: { platform, externalId, metaId, url, authorHandle, format, postedAt, caption,
 * stats, mediaUrl, source, suggestion? }. Returns { created, updated, content }.
 */
export const ingestFound = async (data) => {
  const parsed = data.url ? parseLink(data.url) : null;
  const url = parsed?.ok ? parsed.url : null;
  const externalId = data.externalId ?? parsed?.externalId ?? null;
  const or = [];
  if (url) or.push({ url });
  if (externalId) or.push({ platform: data.platform, externalId });
  const existing = or.length ? await PartnerContent.findOne({ $or: or }) : null;
  if (existing) {
    const merged = mergeStats(existing.stats, existing.statsSource, data.stats, 'meta');
    existing.stats = merged.stats;
    existing.statsSource = merged.statsSource;
    if (merged.changed.length) existing.statsAt = new Date();
    if (data.metaId && !existing.metaId) existing.metaId = data.metaId;
    if (data.mediaUrl) existing.mediaUrl = data.mediaUrl;
    if (data.thumbUrl) existing.thumbUrl = data.thumbUrl;
    existing.missingAt = null;
    if (data.source === 'meta_ig_tag') existing.tagSeen = true;
    await existing.save();
    return { created: false, content: existing, updated: merged.changed.length > 0 };
  }
  const owner = await ownerOf(data.platform, data.authorHandle);
  const c = new PartnerContent({
    partner: owner?._id ?? null,
    platform: data.platform,
    format: data.format,
    url,
    externalId,
    metaId: data.metaId ?? null,
    source: data.source,
    authorHandle: data.authorHandle ?? null,
    postedAt: data.postedAt ?? null,
    expiresAt: data.format === 'story' && data.postedAt ? new Date(+new Date(data.postedAt) + 24 * HOUR) : null,
    caption: String(data.caption || '').slice(0, 2200),
    status: 'owner_unknown',
    mediaUrl: data.mediaUrl ?? null,
    thumbUrl: data.thumbUrl ?? null,
    suggestion: data.suggestion ?? null,
    tagSeen: data.source === 'meta_ig_tag',
    statsAt: data.stats ? new Date() : null,
  });
  const merged = mergeStats({}, {}, data.stats, 'meta');
  c.stats = merged.stats;
  c.statsSource = merged.statsSource;
  await placeFound(c);
  await c.save();
  await sendFoundNotice(c);
  return { created: true, updated: false, content: c };
};

// ── Partner answers ──

/** «هو ده؟»: yes | other (with task) | no. */
export const confirmByPartner = async (c, { answer, task: taskField }) => {
  if (c.status !== 'awaiting_partner') throw err('Nothing to confirm here', 409, 'BAD_STATE', { status: c.status });
  let task = null;
  if (answer === 'yes') {
    task = c.task?.item ? await loadTask(c.task.kind, c.task.item, { partnerId: c.partner }) : null;
    if (!task?.doc.delivery || !isOpen(task.doc.delivery) || !formatAllowed(task.doc.delivery, c.format)) throw err('This task is not open any more', 409, 'TASK_NOT_OPEN');
  } else if (answer === 'other') {
    if (!taskField || typeof taskField !== 'object') throw err('Pick the task', 400, 'TASK_REQUIRED');
    task = await resolveTask(c.partner, taskField, c.format);
  }
  c.status = 'in_review';
  addHistory(c, 'in_review', c.partner);
  if (task) {
    await linkToTask(c, task, { match: 'confirmed', push: true });
  } else {
    c.task = { kind: 'none', ref: null, item: null };
    c.match = 'none';
  }
  await c.save();
  if (task) await refreshDelivery(task);
  return c;
};

/**
 * «هو ده؟» whose suggested task closed (done, quit, missed…) would never reach the partner:
 * suggest their newest open task of that format instead, or send it to review as free content.
 */
export const settleWaiting = async (partnerId) => {
  const waiting = await PartnerContent.find({ partner: partnerId, status: 'awaiting_partner' });
  if (!waiting.length) return 0;
  let moved = 0;
  for (const c of waiting) {
    const open = await openTasksOf(partnerId, { format: c.format });
    if (c.task?.item && open.some((t) => same(t.item, c.task.item))) continue;
    if (open[0]) {
      c.task = { kind: open[0].kind, ref: open[0].parent._id, item: open[0].doc._id };
      c.match = 'suggested';
    } else {
      c.status = 'in_review';
      c.task = { kind: 'none', ref: null, item: null };
      c.match = 'none';
      addHistory(c, 'in_review', null, 'task closed');
    }
    await c.save();
    moved += 1;
  }
  return moved;
};

/** Hourly: «هو ده؟» nobody answered for autoConfirmHours and the partner has exactly one open task of the format. */
export const autoConfirmAll = async (settings, now = new Date()) => {
  const hours = cfg(settings).autoConfirmHours ?? 24;
  const waiting = await PartnerContent.find({ status: 'awaiting_partner', match: 'suggested', createdAt: { $lte: new Date(+now - hours * HOUR) } });
  let confirmed = 0;
  for (const c of waiting) {
    try {
      const open = await openTasksOf(c.partner, { format: c.format });
      const pick = autoConfirmTask(c, open, now, hours);
      if (!pick) continue;
      const task = { kind: pick.kind, doc: pick.doc, parent: pick.parent };
      c.status = 'in_review';
      addHistory(c, 'in_review', null, 'auto');
      await linkToTask(c, task, { match: 'auto', push: true, now });
      await c.save();
      await refreshDelivery(task);
      confirmed += 1;
    } catch (error) {
      logger.error(`Auto confirm failed for ${c._id}: ${error.message}`);
    }
  }
  return confirmed;
};

/** The partner fixes a content the team asked to change. */
export const resubmitByPartner = async (c, { url, statShots = [], postShot = null, settings }) => {
  if (c.status !== 'changes') throw err('Only a content with requested changes can be sent again', 409, 'BAD_STATE', { status: c.status });
  const limits = cfg(settings).limits ?? {};
  if (url) {
    const parsed = parseLink(url);
    if (!parsed.ok) throw err('This link is not valid', 400, 'BAD_LINK');
    await assertNew(parsed, c.partner, c._id);
    c.url = parsed.url;
    c.externalId = parsed.externalId ?? c.externalId;
    c.platform = parsed.platform;
  }
  const task = c.task?.kind && c.task.kind !== 'none' ? { kind: c.task.kind, ref: c.task.ref } : { kind: 'none' };
  const base = { kind: 'screenshot', content: c._id, partner: c.partner, task, uploadedBy: c.partner, source: 'partner_upload', limits };
  if (statShots.length) {
    const old = [...(c.statShots ?? []), c.screenshot];
    const fresh = [];
    for (const shot of statShots.slice(0, MAX_STAT_SHOTS)) fresh.push((await saveUpload(shot, base))._id);
    c.statShots = fresh;
    c.screenshot = null;
    c.ai = { status: 'off', unclear: [], error: '', tries: 0 };
    await removeMedia(old).catch(() => {});
  }
  if (postShot) {
    const old = c.postShot;
    c.postShot = (await saveUpload(postShot, base))._id;
    await removeMedia([old]).catch(() => {});
  }
  c.status = 'in_review';
  addHistory(c, 'in_review', c.partner, 'resubmitted');
  await c.save();
  await refreshTaskOf(c);
  if (url && c.platform === 'instagram' && igTagsOn(settings)) void lookUp(c._id, { settings });
  return c;
};

// ── The team reviews ──

const mustBe = (c, list) => {
  if (!list.includes(c.status)) throw err(`A ${c.status} content cannot do this`, 409, 'BAD_STATE', { status: c.status });
};

const afterChange = async (c, before) => {
  await refreshTaskOf(c);
  if (c.task?.kind === 'none' || !c.task?.kind) await recountChallenges(c);
  void before;
};

/** The story the partner sent becomes the library file (no upload task for it). */
const copyStoryFile = async (c, settings) => {
  if (!c.storyFile) return null;
  try {
    const story = await MediaFile.findById(c.storyFile);
    if (!story) return null;
    const task = c.task?.kind && c.task.kind !== 'none' ? { kind: c.task.kind, ref: c.task.ref } : { kind: 'none' };
    return await copyMedia(story, { kind: 'content', content: c._id, partner: c.partner, task, uploadedBy: null, source: 'partner_upload', limits: { ...(cfg(settings ?? {}).limits ?? {}), imageMb: 1e6, videoMb: 1e6 } });
  } catch (error) {
    logger.error(`Could not copy the story file of ${c._id}: ${error.message}`);
    return null;
  }
};

const fileWith = (c, patch) => ({ state: c.file?.state ?? 'none', mediaFile: c.file?.mediaFile ?? null, taskAt: c.file?.taskAt ?? null, notNeededBy: c.file?.notNeededBy ?? null, mark: c.file?.mark ?? null, askedAt: c.file?.askedAt ?? null, claimedBy: c.file?.claimedBy ?? null, claimedAt: c.file?.claimedAt ?? null, expectedAt: c.file?.expectedAt ?? null, noFile: c.file?.noFile ?? null, ...patch });

/** The partner said the video of the task follows, and it never came. Such a delivery is not complete (pure). */
export const owesVideo = (c) => Boolean(c.task?.item) && c.format === 'reel' && Boolean(c.file?.expectedAt) && c.file.state !== 'saved' && !c.file.noFile;

export const approveContent = async (c, { by, saveFile = true, settings = null }) => {
  mustBe(c, ['in_review', 'changes']);
  // `saveFile: false` is the team saying out loud that this one needs no video.
  if (saveFile !== false && owesVideo(c)) throw err('The original video has not arrived', 409, 'VIDEO_NOT_SENT');
  const before = c.status;
  c.status = 'approved';
  c.review = { by, at: new Date(), note: '' };
  addHistory(c, 'approved', by);
  if (saveFile === false) {
    if (c.file.state !== 'saved') c.file = fileWith(c, { state: 'not_needed', notNeededBy: by });
  } else if (c.file.state !== 'saved') {
    const media = await copyStoryFile(c, settings);
    c.file = media ? fileWith(c, { state: 'saved', mediaFile: media._id }) : fileWith(c, { state: 'task', taskAt: new Date() });
  }
  await c.save();
  await afterChange(c, before);
  if (c.partner) await noticeTo(c.partner, 'contentApproved', { contentId: String(c._id), format: c.format });
  // Meta may still give the video: the upload task closes by itself when it does.
  if (c.file.state === 'task' && c.platform === 'instagram' && settings && igTagsOn(settings)) void saveFromMeta(c._id, settings);
  return c;
};

export const requestChanges = async (c, { by, note }) => {
  mustBe(c, ['in_review', 'approved']);
  if (!String(note || '').trim()) throw err('Write what to change', 400, 'NOTE_REQUIRED');
  const before = c.status;
  c.status = 'changes';
  c.review = { by, at: new Date(), note: String(note).trim().slice(0, 500) };
  addHistory(c, 'changes', by, c.review.note);
  if (before === 'approved' && c.file.state === 'task') c.file = fileWith(c, { state: 'none', taskAt: null });
  await c.save();
  await afterChange(c, before);
  if (c.partner) {
    const task = c.task?.item ? await loadTask(c.task.kind, c.task.item) : null;
    const label = task ? await taskLabel(task.kind, task.parent, task.doc) : '';
    await noticeTo(c.partner, 'contentChanges', { contentId: String(c._id), note: c.review.note, label }, (l) => ({ title: partnerTitle(label, l), note: c.review.note, format: c.format }));
  }
  return c;
};

export const rejectContent = async (c, { by, note = '' }) => {
  mustBe(c, ['in_review', 'changes', 'owner_unknown', 'awaiting_partner', 'approved']);
  const before = c.status;
  c.status = 'rejected';
  c.review = { by, at: new Date(), note: String(note || '').trim().slice(0, 500) };
  addHistory(c, 'rejected', by, c.review.note);
  if (c.task?.item && c.task.kind !== 'none') {
    const task = await loadTask(c.task.kind, c.task.item);
    if (task?.doc?.delivery) {
      task.doc.delivery.items = task.doc.delivery.items.filter((id) => !same(id, c._id));
      task.doc.markModified('delivery');
      await task.doc.save();
    }
  }
  if (c.file.state === 'task') c.file = fileWith(c, { state: 'none', taskAt: null });
  await c.save();
  await afterChange(c, before);
  if (c.partner) await noticeTo(c.partner, 'contentRejected', { contentId: String(c._id), note: c.review.note });
  return c;
};

/** Back to the review queue (also from approved: the cash row is taken back if it was needed). */
export const reopenContent = async (c, { by }) => {
  mustBe(c, ['approved', 'rejected', 'changes', 'gone']);
  const before = c.status;
  c.status = 'in_review';
  c.review = { by, at: new Date(), note: '' };
  addHistory(c, 'in_review', by, 'reopened');
  if (c.file.state === 'task') c.file = fileWith(c, { state: 'none', taskAt: null });
  c.gone = null;
  c.missingAt = null;
  if (c.task?.item && c.task.kind !== 'none') {
    const task = await loadTask(c.task.kind, c.task.item);
    if (task?.doc?.delivery && !task.doc.delivery.items.some((id) => same(id, c._id))) {
      task.doc.delivery.items.push(c._id);
      task.doc.markModified('delivery');
      await task.doc.save();
    }
  }
  await c.save();
  await afterChange(c, before);
  return c;
};

export const markGone = async (c, { by = null } = {}) => {
  if (c.status === 'gone') return c;
  const before = c.status;
  c.gone = { at: new Date(), lastStats: c.stats?.toObject?.() ?? c.stats, prev: before };
  c.status = 'gone';
  c.missingAt = null;
  addHistory(c, 'gone', by);
  await c.save();
  await afterChange(c, before);
  return c;
};

/** Every post we found from this account and could not place now belongs to `partnerId`. Returns how many moved. */
export const giveToOwner = async (platform, handle, partnerId, { by = null } = {}) => {
  const key = accountKey(platform, handle);
  if (!key) return 0;
  const rows = await PartnerContent.find({ platform, status: 'owner_unknown', authorHandle: platform === 'instagram' ? `@${key}` : key }).sort({ postedAt: 1 });
  for (const c of rows) {
    c.partner = partnerId;
    c.suggestion = null;
    await placeFound(c, { by });
    await c.save();
    await sendFoundNotice(c);
  }
  return rows.length;
};

/** The team says whose it is. `remember` keeps the username → partner link, and moves the account's other posts too. */
export const assignOwner = async (c, { partnerId, remember, by }) => {
  mustBe(c, ['owner_unknown']);
  const user = await User.findById(partnerId).select('name email partner referralCode').lean();
  if (!user?.partner?.isPartner) throw err('This person is not an active partner', 409, 'NOT_PARTNER');
  c.partner = user._id;
  if (remember) {
    const key = accountKey(c.platform, c.authorHandle);
    if (key && ['instagram', 'facebook'].includes(c.platform)) {
      await PartnerSocialLink.updateOne({ platform: c.platform, key }, { $set: { partner: user._id, by, at: new Date() } }, { upsert: true });
    }
  }
  await placeFound(c, { by });
  await c.save();
  await sendFoundNotice(c);
  if (remember && c.authorHandle) await giveToOwner(c.platform, c.authorHandle, user._id, { by });
  return c;
};

/** The account was remembered for the wrong partner: forget it, and take back its posts nobody decided on. Returns how many. */
export const forgetAccount = async (c, { by = null } = {}) => {
  const key = accountKey(c.platform, c.authorHandle);
  const gone = key && c.partner ? await PartnerSocialLink.findOneAndDelete({ platform: c.platform, key, partner: c.partner }) : null;
  if (!gone) throw err('This account is not remembered', 409, 'BAD_STATE');
  const rows = await PartnerContent.find({ platform: c.platform, authorHandle: c.authorHandle, partner: c.partner, source: /^meta_/, $or: [{ status: 'awaiting_partner' }, { status: 'in_review', 'task.kind': 'none' }] });
  for (const row of rows) {
    row.partner = null;
    row.status = 'owner_unknown';
    row.task = { kind: 'none', ref: null, item: null };
    row.match = 'none';
    addHistory(row, 'owner_unknown', by, 'account unlinked');
    await row.save();
  }
  return rows.length;
};

/** Admin edits: stats (become manual), format, products, relink. */
export const editContent = async (c, { stats, task, format, products }) => {
  if (products !== undefined) c.products = products;
  if (stats) {
    const merged = mergeStats(c.stats, c.statsSource, stats, 'manual');
    c.stats = merged.stats;
    c.statsSource = merged.statsSource;
    c.statsAt = new Date();
    c.ai.unclear = (c.ai?.unclear ?? []).filter((k) => !merged.changed.includes(k));
  }
  if (format && format !== c.format) {
    if (!['reel', 'post'].includes(format) || c.format === 'story') throw err('Only reel and post can be switched', 400, 'BAD_FORMAT');
    c.format = format;
  }
  if (task) {
    if (c.task?.item && c.task.kind !== 'none') await unlinkFromTask(c);
    if (task.kind !== 'none') {
      if (!c.partner) throw err('This content has no owner yet', 409, 'OWNER_UNKNOWN');
      const next = await loadTask(task.kind, task.item, { partnerId: c.partner });
      if (!next?.doc.delivery || !formatAllowed(next.doc.delivery, c.format)) throw err('This task does not take this kind of content', 409, 'TASK_NOT_OPEN');
      await linkToTask(c, next, { match: 'confirmed', push: ['in_review', 'changes', 'approved'].includes(c.status) });
      await c.save();
      await refreshDelivery(next);
    } else {
      c.task = { kind: 'none', ref: null, item: null };
      c.match = 'none';
    }
  }
  await c.save();
  return c;
};

/** Delete a content with its files; its task is refreshed. */
export const deleteContent = async (c) => {
  const files = await MediaFile.find({ content: c._id }).select('_id').lean();
  const shown = await Product.find({ 'videos.file': { $in: files.map((f) => f._id) } }).select('name nameAr').lean();
  if (shown.length) throw err(`Its video is on: ${shown.map((p) => p.name).join(', ')}. Take it off first.`, 409, 'FILE_IN_USE', { products: shown.map((p) => p.nameAr || p.name) });
  const approved = c.status === 'approved';
  await unlinkFromTask(c);
  await removeMedia([...files.map((f) => f._id), c.screenshot, ...(c.statShots ?? []), c.postShot, c.storyFile, c.file?.mediaFile].filter(Boolean));
  await PartnerContent.deleteOne({ _id: c._id });
  if (approved) await recountChallenges(c);
};

/** A post whose owner nobody knows takes one too: the team may keep it in the library. */
export const CAN_TAKE_FILE = ['approved', 'in_review', 'changes', 'owner_unknown'];

/**
 * May the partner send the video itself? While nothing is saved, in place of a copy taken from the platform, or when
 * the team asked for the original. A file the team chose is never replaced by them otherwise.
 */
export const partnerMaySendFile = (c, saved) => CAN_TAKE_FILE.includes(c.status) && (Boolean(c.file?.askedAt) || c.file?.state !== 'saved' || saved?.source === 'meta_download');

/** Ask the partner for the file as it left their phone. */
export const askOriginal = async (c) => {
  if (!CAN_TAKE_FILE.includes(c.status) || !c.partner || c.format !== 'reel') throw err('This content cannot take a video now', 409, 'BAD_STATE', { status: c.status });
  c.file = fileWith(c, { askedAt: new Date() });
  await c.save();
  await noticeTo(c.partner, 'originalAsked', { contentId: String(c._id), format: c.format }, () => ({ format: c.format, url: c.url }));
  return c;
};

/** The team watched the file: is a platform's mark on it? */
export const markFile = async (c, mark) => {
  if (c.file?.state !== 'saved') throw err('There is no file yet', 409, 'BAD_STATE');
  c.file = fileWith(c, { mark });
  await c.save();
  return c;
};
/** The content, if it can take a file now; otherwise null. */
export const contentForFile = (id) => PartnerContent.findOne({ _id: id, status: { $in: CAN_TAKE_FILE } });

/** What a library file keeps of the content it belongs to. */
export const fileFields = (c) => ({ kind: 'content', content: c._id, partner: c.partner, task: c.task?.kind && c.task.kind !== 'none' ? { kind: c.task.kind, ref: c.task.ref } : { kind: 'none' } });

/** Make a saved file the content's file. A file it replaces is removed, and products that showed it show the new one. */
export const useFile = async (c, media) => {
  const old = c.file?.mediaFile;
  c.file = fileWith(c, { state: 'saved', mediaFile: media._id, taskAt: c.file?.taskAt ?? new Date(), notNeededBy: null, mark: null, askedAt: null, claimedBy: null, claimedAt: null, expectedAt: null, noFile: null });
  await c.save();
  if (old && !same(old, media._id)) {
    await Product.updateMany({ 'videos.file': old }, { $set: { 'videos.$[video].file': media._id } }, { arrayFilters: [{ 'video.file': old }] });
    await removeMedia([old]).catch(() => {});
  }
  return media;
};

/** The team saves the file for a content, sent as one form (pictures; videos also arrive in pieces, see mediaLibrary.js). */
export const attachFile = async (c, upload, { by, source = 'admin_upload', settings }) => {
  const old = c.file?.mediaFile;
  if (old && !isVideo(upload.mimetype) && (await Product.exists({ 'videos.file': old }))) throw err('A product shows this video. Replace it with a video, or take it off the product first.', 409, 'FILE_IN_USE');
  return useFile(c, await saveUpload(upload, { ...fileFields(c), uploadedBy: by, source, limits: cfg(settings).limits ?? {} }));
};

/** «أنا هعملها»: one person holds an upload task at a time, so two people never do the same work. */
export const claimFile = async (id, userId) => {
  const done = await PartnerContent.updateOne({ _id: id, 'file.state': 'task', 'file.claimedBy': { $in: [null, userId] } }, { $set: { 'file.claimedBy': userId, 'file.claimedAt': new Date() } });
  if (done.matchedCount) return;
  const c = await PartnerContent.findById(id).select('file').populate('file.claimedBy', 'name').lean();
  if (!c) throw err('Content not found', 404, 'NOT_FOUND');
  if (c.file?.state !== 'task') throw err('This file is done already', 409, 'BAD_STATE');
  throw err('Someone else has it', 409, 'CLAIMED', { by: c.file.claimedBy?.name ?? '' });
};

export const releaseFile = (id) => PartnerContent.updateOne({ _id: id }, { $set: { 'file.claimedBy': null, 'file.claimedAt': null } });

/** The team looked: a post Meta stopped showing is still there. */
export const stillThere = async (c) => {
  c.missingAt = null;
  // Its own look says it exists, so the list of tags no longer decides.
  c.metaLook = 'ok';
  await c.save();
  return c;
};

export const fileNotNeeded = async (c, { by }) => {
  if (c.file.state === 'saved') throw err('A file is already saved', 409, 'BAD_STATE');
  c.file = fileWith(c, { state: 'not_needed', notNeededBy: by });
  await c.save();
  return c;
};

/** Does the partner own this attachment (their own screenshot / story / problem photo)? */
export const partnerOwnsFile = (partnerId, media) => Boolean(media) && ['screenshot', 'story', 'problem'].includes(media.kind) && Boolean(media.partner) && same(media.partner, partnerId);

/** The team adds a content for a partner: source 'admin', straight to review. `files`: { screenshot, file } temp uploads. */
export const addByAdmin = async ({ by, partnerId, url, platform, format, task: taskField, files = {}, settings }) => {
  const partner = await User.findById(partnerId).select('name partner referralCode').lean();
  if (!partner?.partner?.isPartner) throw err('This person is not an active partner', 409, 'NOT_PARTNER');
  const limits = cfg(settings).limits ?? {};
  let parsed = null;
  let plat = ['instagram', 'facebook', 'tiktok', 'other'].includes(platform) ? platform : 'instagram';
  let fmt = ['reel', 'post', 'story'].includes(format) ? format : 'post';
  if (url) {
    parsed = parseLink(url);
    if (!parsed.ok) throw err('This link is not valid', 400, 'BAD_LINK');
    plat = parsed.platform;
    fmt = fmt === 'story' ? 'story' : resolveFormat(parsed, format);
    await assertNew(parsed, partnerId);
  } else if (fmt !== 'story' && !files.file) {
    throw err('Add a link or a file', 400, 'BAD_LINK');
  }
  const task = taskField && taskField !== 'none' ? await resolveTask(partnerId, taskField, fmt) : null;
  const _id = new mongoose.Types.ObjectId();
  const saved = [];
  try {
    const taskRef = task ? { kind: task.kind, ref: task.parent._id } : { kind: 'none' };
    const base = { content: _id, partner: partnerId, task: taskRef, uploadedBy: by, source: 'admin_upload', limits };
    const statShots = [];
    for (const shot of (files.statShots ?? []).slice(0, MAX_STAT_SHOTS)) {
      const media = await saveUpload(shot, { ...base, kind: 'screenshot' });
      saved.push(media._id);
      statShots.push(media._id);
    }
    const library = files.file ? await saveUpload(files.file, { ...base, kind: 'content' }) : null;
    if (library) saved.push(library._id);
    const now = new Date();
    const c = new PartnerContent({
      _id,
      partner: partnerId,
      platform: plat,
      format: fmt,
      url: parsed?.url ?? null,
      externalId: parsed?.externalId ?? null,
      source: 'admin',
      authorHandle: parsed?.handle ? `@${parsed.handle}` : null,
      postedAt: fmt === 'story' ? now : null,
      expiresAt: fmt === 'story' ? new Date(+now + 24 * HOUR) : null,
      statShots,
      status: 'in_review',
      file: library ? { state: 'saved', mediaFile: library._id, taskAt: now } : {},
    });
    addHistory(c, 'in_review', by, 'added by the team');
    if (task) await linkToTask(c, task, { match: 'confirmed', push: true, now });
    await c.save();
    if (task) await refreshDelivery(task);
    if (plat === 'instagram' && parsed && igTagsOn(settings) && fmt !== 'story') void lookUp(c._id, { settings });
    return c;
  } catch (error) {
    if (saved.length) await removeMedia(saved).catch(() => {});
    if (error?.code === 11000) throw err('This link was already sent', 409, 'DUPLICATE_LINK', { status: 'in_review', mine: false });
    throw error;
  } finally {
    discardUploads({ files: Object.fromEntries(Object.entries(files).filter(([, f]) => f).map(([k, f]) => [k, [f].flat()])) });
  }
};
