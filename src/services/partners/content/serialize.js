// src/services/partners/content/serialize.js
//
// The shapes of phase 5: `contentCard` (admin), `myContent` and `taskCard` (partner), file references.
// Contract: docs/partners-hub/plans/phase5-api.md §5 and §6.
import CampaignEntry from '../../../models/CampaignEntry.js';
import LoyaltySettings from '../../../models/LoyaltySettings.js';
import MediaFile from '../../../models/MediaFile.js';
import PartnerCampaign from '../../../models/PartnerCampaign.js';
import PartnerContent from '../../../models/PartnerContent.js';
import PartnerSocialLink from '../../../models/PartnerSocialLink.js';
import PrBatch from '../../../models/PrBatch.js';
import PrRequest from '../../../models/PrRequest.js';
import Product from '../../../models/Product.js';
import User from '../../../models/User.js';
import { DAY, pickLang, same } from '../shared.js';
import { watchLink } from '../../mediaLibrary.js';
import { statShotsOf } from './ai.js';
import { accountKey, igTagsOn, partnerMaySendFile } from './content.js';
import { normalizeHandle } from './manual.js';
import { missingWhy } from './stats.js';
import { OPEN_STATES, isApprovedItem, requiredText, tasksOf } from './delivery.js';

export const ADMIN_FILES = '/api/v1/partners/content/files';
export const PARTNER_FILES = '/api/v1/partners/me/files';

export const fileRef = (m, base = ADMIN_FILES) => (m ? { _id: m._id, mime: m.mime, size: m.size, url: `${base}/${m._id}`, watch: watchLink(m._id), poster: m.poster ? watchLink(m._id, 'poster') : null, hevc: Boolean(m.hevc), name: m.originalName || '', source: m.source ?? null } : null);

/** "قدّم بفكرة: عرض الشتا · سيروم فيتامين سي" for batch tasks, the title for campaign tasks. Map(taskItemId → label). */
export const taskLabels = async (contents) => {
  const out = new Map();
  const campaigns = contents.filter((c) => c.task?.kind === 'campaign' && c.task.ref);
  const batches = contents.filter((c) => c.task?.kind === 'batch' && c.task.item);
  const [camps, requests] = await Promise.all([
    campaigns.length ? PartnerCampaign.find({ _id: { $in: [...new Set(campaigns.map((c) => String(c.task.ref)))] } }).select('titleAr').lean() : [],
    batches.length ? PrRequest.find({ _id: { $in: batches.map((c) => c.task.item) } }).select('batch product').lean() : [],
  ]);
  const [batchRows, products] = await Promise.all([
    requests.length ? PrBatch.find({ _id: { $in: [...new Set(requests.map((r) => String(r.batch)))] } }).select('number titleAr').lean() : [],
    requests.length ? Product.find({ _id: { $in: requests.map((r) => r.product).filter(Boolean) } }).select('nameAr nameEn name').lean() : [],
  ]);
  for (const c of campaigns) out.set(String(c.task.item ?? c.task.ref), camps.find((x) => same(x._id, c.task.ref))?.titleAr ?? '');
  for (const r of requests) {
    const b = batchRows.find((x) => same(x._id, r.batch));
    const p = products.find((x) => same(x._id, r.product));
    out.set(String(r._id), [`قدّم بفكرة: ${b?.titleAr || b?.number || ''}`, p?.nameAr || p?.nameEn || p?.name].filter(Boolean).join(' · '));
  }
  return out;
};

/** Load everything the cards need for many contents at once. */
export const cardContext = async (contents) => {
  const userIds = [...new Set(contents.flatMap((c) => [c.partner, c.suggestion, c.file?.claimedBy]).filter(Boolean).map(String))];
  const fileIds = [...new Set(contents.flatMap((c) => [c.postShot, c.storyFile, c.file?.mediaFile, ...statShotsOf(c)]).filter(Boolean).map(String))];
  const handles = [...new Set(contents.filter((c) => c.partner && c.authorHandle).map((c) => accountKey(c.platform, c.authorHandle)))];
  const [users, files, labels, settings, links] = await Promise.all([
    userIds.length ? User.find({ _id: { $in: userIds } }).select('name referralCode partner.instagram partner.facebook').lean() : [],
    fileIds.length ? MediaFile.find({ _id: { $in: fileIds } }).select('mime size originalName source poster hevc').lean() : [],
    taskLabels(contents),
    LoyaltySettings.getSingleton(),
    handles.length ? PartnerSocialLink.find({ key: { $in: handles } }).lean() : [],
  ]);
  return { linked: new Set(links.map((l) => `${l.platform}:${l.key}:${l.partner}`)), metaOn: igTagsOn(settings), users: new Map(users.map((u) => [String(u._id), u])), files: new Map(files.map((f) => [String(f._id), f])), labels };
};

const partnerRef = (u) => (u ? { _id: u._id, name: u.name, code: u.referralCode ?? null, instagram: u.partner?.instagram ?? '' } : null);
const by = (u) => (u ? { _id: u._id, name: u.name } : null);
/** The post is from another Instagram account than the one this partner saved. */
const otherAccount = (c, u) => {
  const [author, own] = [normalizeHandle(c.authorHandle), normalizeHandle(u?.partner?.instagram)];
  return c.platform === 'instagram' && Boolean(author && own && author !== own);
};
const lite = (u) => (u ? { _id: u._id, name: u.name, code: u.referralCode ?? null } : null);

export const contentCard = (c, ctx, now = new Date()) => {
  const plain = c.toObject ? c.toObject() : c;
  const hoursLeft = plain.format === 'story' && plain.expiresAt ? Math.max(0, Math.ceil((+new Date(plain.expiresAt) - +now) / 3600000)) : null;
  const key = plain.task?.item ? String(plain.task.item) : plain.task?.ref ? String(plain.task.ref) : null;
  const owner = ctx.users.get(String(plain.partner));
  const shots = statShotsOf(plain).map((id) => fileRef(ctx.files.get(id))).filter(Boolean);
  return {
    _id: plain._id,
    partner: partnerRef(ctx.users.get(String(plain.partner))),
    suggestion: lite(ctx.users.get(String(plain.suggestion))),
    platform: plain.platform,
    format: plain.format,
    url: plain.url,
    source: plain.source,
    authorHandle: plain.authorHandle,
    postedAt: plain.postedAt,
    expiresAt: plain.expiresAt,
    hoursLeft,
    task: { kind: plain.task?.kind ?? 'none', ref: plain.task?.ref ?? null, item: plain.task?.item ?? null, label: plain.task?.kind && plain.task.kind !== 'none' ? ctx.labels.get(key) ?? null : null },
    match: plain.match,
    status: plain.status,
    stats: plain.stats,
    statsSource: plain.statsSource,
    statsAt: plain.statsAt,
    /** Why each number that is not here is missing. */
    missing: missingWhy(plain, { metaOn: ctx.metaOn }),
    ai: { status: plain.ai?.status ?? 'off', unclear: plain.ai?.unclear ?? [], proposed: plain.ai?.proposed ?? null, reason: plain.ai?.reason ?? null, readAt: plain.ai?.readAt ?? null },
    statShots: shots,
    postShot: fileRef(ctx.files.get(String(plain.postShot))),
    caption: plain.caption ?? '',
    otherAccount: otherAccount(plain, owner),
    /** The team said this account is this partner's, and it is remembered. */
    linked: Boolean(plain.partner && plain.authorHandle) && ctx.linked.has(`${plain.platform}:${accountKey(plain.platform, plain.authorHandle)}:${plain.partner}`),
    /** Meta stopped showing it: somebody has to look. */
    missingAt: plain.missingAt ?? null,
    /** true = Meta saw our tag, null = nobody can tell without opening the post. */
    tag: plain.tagSeen || String(plain.source).startsWith('meta_') ? true : null,
    storyFile: fileRef(ctx.files.get(String(plain.storyFile))),
    rating: plain.rating?.stars ?? null,
    file: { state: plain.file?.state ?? 'none', mark: plain.file?.mark ?? null, askedAt: plain.file?.askedAt ?? null, expectedAt: plain.file?.expectedAt ?? null, noFile: plain.file?.noFile ?? null, claimedBy: by(ctx.users.get(String(plain.file?.claimedBy))), claimedAt: plain.file?.claimedAt ?? null, mediaFile: fileRef(ctx.files.get(String(plain.file?.mediaFile))) },
    review: plain.review,
    late: plain.late,
    gone: plain.gone,
    createdAt: plain.createdAt,
  };
};

/** Cards for many contents (one context load). */
export const contentCards = async (contents) => {
  const ctx = await cardContext(contents);
  return contents.map((c) => contentCard(c, ctx));
};

/** A smaller card for lists inside folders and upload rows. */
export const contentLite = (card) => ({
  _id: card._id,
  partner: card.partner ? { _id: card.partner._id, name: card.partner.name, code: card.partner.code } : null,
  platform: card.platform,
  format: card.format,
  url: card.url,
  status: card.status,
  task: card.task,
  file: card.file,
  postShot: card.postShot,
  storyFile: card.storyFile,
  authorHandle: card.authorHandle,
  expiresAt: card.expiresAt,
  hoursLeft: card.hoursLeft,
  createdAt: card.createdAt,
});

// ── Partner side ──

/** Map(fileId → where it came from) of the saved library files. */
export const savedFiles = async (contents) => {
  const ids = contents.map((c) => c.file?.mediaFile).filter(Boolean);
  return new Map((ids.length ? await MediaFile.find({ _id: { $in: ids } }).select('source').lean() : []).map((f) => [String(f._id), f]));
};

/** What a partner sees of one of their contents. */
export const myContent = (c, labels = new Map(), files = new Map()) => {
  const key = c.task?.item ? String(c.task.item) : c.task?.ref ? String(c.task.ref) : null;
  return {
    _id: c._id,
    platform: c.platform,
    format: c.format,
    url: c.url,
    status: c.status,
    task: { kind: c.task?.kind ?? 'none', ref: c.task?.ref ?? null, label: c.task?.kind && c.task.kind !== 'none' ? labels.get(key) ?? null : null },
    postedAt: c.postedAt,
    createdAt: c.createdAt,
    note: c.status === 'changes' ? c.review?.note ?? '' : '',
    late: c.late,
    authorHandle: c.authorHandle,
    /** `send`: the partner can upload the video itself. `asked`: the team is waiting for it. `owed`: they said it follows, and it did not arrive whole. */
    file: { send: c.format === 'reel' && partnerMaySendFile(c, files.get(String(c.file?.mediaFile))), asked: Boolean(c.file?.askedAt), owed: Boolean(c.file?.expectedAt) && c.file?.state !== 'saved', original: files.get(String(c.file?.mediaFile))?.source === 'partner_upload' },
    shots: statShotsOf(c).map((id) => ({ _id: id, url: `${PARTNER_FILES}/${id}` })),
    postShot: c.postShot ? { _id: c.postShot, url: `${PARTNER_FILES}/${c.postShot}` } : null,
  };
};

const daysLeftOf = (delivery, now) => {
  if (delivery.state === 'paused') return delivery.pausedLeftMs != null ? Math.ceil(delivery.pausedLeftMs / DAY) : null;
  return delivery.deliverBy ? Math.ceil((+new Date(delivery.deliverBy) - +now) / DAY) : null;
};

/** The product shown on a task: the PR request's product, or the first product of the campaign bundle. */
const productOf = (kind, doc, parent, products) => {
  const id = kind === 'batch' ? doc.product : parent.reward?.bundle?.[0]?.product;
  const p = id ? products.get(String(id)) : null;
  return p ? { name: p.nameAr || p.nameEn || p.name, nameAr: p.nameAr, nameEn: p.nameEn, image: p.images?.[0] ?? null } : null;
};

/** The partner's task cards. `statuses`: which tasks (default: every task still in play or finished). */
export const taskCards = async (partnerId, { lang = 'ar', settings, only = null, now = new Date() } = {}) => {
  const tasks = await tasksOf(partnerId);
  const live = tasks.filter((t) => t.doc.delivery && !['cancelled'].includes(t.doc.delivery.state) && (only ? only(t) : true));
  const itemIds = live.flatMap((t) => t.doc.delivery.items);
  const awaiting = await PartnerContent.find({ partner: partnerId, status: 'awaiting_partner' }).lean();
  const contents = itemIds.length ? await PartnerContent.find({ _id: { $in: itemIds } }).lean() : [];
  const products = new Map(
    (await Product.find({ _id: { $in: live.map((t) => (t.kind === 'batch' ? t.doc.product : t.parent.reward?.bundle?.[0]?.product)).filter(Boolean) } }).select('nameAr nameEn name images').lean()).map((p) => [String(p._id), p])
  );
  const [labels, files] = await Promise.all([taskLabels([...contents, ...awaiting]), savedFiles(contents)]);
  const extendDays = settings?.partnersHub?.content?.extendDays ?? 7;
  return live.map(({ kind, doc, parent }) => {
    const d = doc.delivery;
    const mine = contents.filter((c) => d.items.some((id) => same(id, c._id)));
    const waiting = awaiting.find((c) => same(c.task?.item, doc._id)) ?? null;
    const received = Boolean(doc.receivedAt);
    const counted = mine.filter((c) => c.status !== 'rejected' && d.anyOf.includes(c.format));
    const approved = counted.filter(isApprovedItem);
    const lastSubmit = counted.reduce((m, c) => Math.max(m, +new Date(c.createdAt)), 0);
    const text = requiredText(d.anyOf, d.count, lang);
    const open = OPEN_STATES.includes(d.state);
    return {
      kind,
      item: doc._id,
      ref: parent._id,
      title: kind === 'campaign' ? pickLang(lang, parent.titleAr, parent.titleEn) : lang === 'en' ? `Pitch: ${parent.titleEn || parent.titleAr || parent.number}` : `قدّم بفكرة: ${parent.titleAr || parent.number}`,
      product: productOf(kind, doc, parent, products),
      required: { anyOf: d.anyOf, count: d.count, text },
      tag: parent.content?.tag ?? '@oxxila.pharma',
      adLabel: kind === 'campaign' ? parent.content?.adLabel !== false : true,
      publicAccount: true,
      delivery: {
        state: d.state,
        deliverBy: d.deliverBy,
        daysLeft: daysLeftOf(d, now),
        extension: d.extension ? { days: d.extension.days, by: d.extension.by, at: d.extension.at } : null,
        problem: d.problem ? { kind: d.problem.kind, note: d.problem.note, state: d.problem.state, answerNote: d.problem.answerNote, answeredAt: d.problem.answeredAt, at: d.problem.at } : null,
        canExtend: open && !d.extension?.partnerUsed && Boolean(d.deliverBy) && +now <= +new Date(d.deliverBy) + 2 * DAY,
        extendDays,
        canProblem: received && ['due', 'late', 'changes'].includes(d.state) && d.problem?.state !== 'open',
        canQuit: received && !['done', 'quit', 'cancelled'].includes(d.state),
        quit: d.quit ? { at: d.quit.at, reason: d.quit.reason } : null,
      },
      steps: [
        { key: 'received', at: doc.receivedAt ?? null, done: received },
        { key: 'posted', at: mine.length ? new Date(Math.min(...mine.map((c) => +new Date(c.createdAt)))) : null, done: mine.length > 0 },
        { key: 'delivered', at: counted.length >= d.count ? new Date(lastSubmit) : null, done: counted.length >= d.count },
        { key: 'review', at: d.doneAt ?? null, state: d.state === 'done' || approved.length >= d.count ? 'approved' : d.state === 'changes' ? 'changes' : 'wait' },
      ],
      contents: mine.map((c) => myContent(c, labels, files)),
      waiting: waiting ? myContent(waiting, labels) : null,
      note: mine.find((c) => c.status === 'changes')?.review?.note ?? '',
    };
  });
};

/** Free + task content of a partner for the "delivered" list (last 30). */
export const deliveredList = async (partnerId) => {
  const rows = await PartnerContent.find({ partner: partnerId, status: { $nin: ['owner_unknown', 'awaiting_partner'] } }).sort({ createdAt: -1 }).limit(30).lean();
  const [labels, files] = await Promise.all([taskLabels(rows), savedFiles(rows)]);
  return rows.map((c) => myContent(c, labels, files));
};

/** Does the partner own any task (so deliveries never disappear while work is running)? */
export const hasTasks = async (partnerId) => Boolean((await CampaignEntry.exists({ partner: partnerId, delivery: { $ne: null } })) || (await PrRequest.exists({ partner: partnerId, delivery: { $ne: null } })));
