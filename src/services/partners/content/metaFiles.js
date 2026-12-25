// src/services/partners/content/metaFiles.js
//
// Files Meta gives for a post: the video (or picture) goes to the partner's folder, a still goes on the card.
// Meta's links stop working after a while, so a dead one is asked for again before giving up. Nothing here throws:
// what could not be saved stays an upload task for the team.
import logger from '../../../config/logger.js';
import PartnerContent from '../../../models/PartnerContent.js';
import User from '../../../models/User.js';
import { normalizeHandle } from './manual.js';
import { readAccount } from './metaAccount.js';
import { graph, tokenSet } from './metaClient.js';
import { assertSpace, removeMedia, saveBuffer } from './storage.js';

/** Files only ever come from Meta's own servers. */
export const isMetaHost = (link) => {
  try {
    const u = new URL(link);
    return u.protocol === 'https:' && /(^|\.)(fbcdn\.net|cdninstagram\.com)$/.test(u.hostname);
  } catch {
    return false;
  }
};

/** { buffer, mime } or null (dead link, too big, not a file we keep). */
export const download = async (link, maxMb, { fetchImpl = fetch } = {}) => {
  if (!link || !isMetaHost(link)) return null;
  try {
    const res = await fetchImpl(link, { signal: AbortSignal.timeout(90000), redirect: 'error' });
    if (!res.ok) return null;
    const max = maxMb * 1024 * 1024;
    if (Number(res.headers.get('content-length') || 0) > max) return null;
    const mime = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!/^(image\/(jpeg|png|webp)|video\/(mp4|quicktime|webm))$/.test(mime)) return null;
    const buffer = Buffer.from(await res.arrayBuffer());
    return buffer.length > max || !buffer.length ? null : { buffer, mime };
  } catch {
    return null;
  }
};

/** A working link for the post's file, asked from the account again. */
const freshLinks = async (c, call) => {
  const partner = c.partner ? await User.findById(c.partner).select('partner.instagram').lean() : null;
  const handle = normalizeHandle(c.authorHandle) || normalizeHandle(partner?.partner?.instagram);
  if (!handle || c.platform !== 'instagram' || !tokenSet()) return null;
  try {
    const post = (await readAccount(handle, { call })).posts.get(c.externalId);
    return post ? { mediaUrl: post.mediaUrl, thumbUrl: post.thumbUrl } : null;
  } catch {
    return null;
  }
};

const metaOf = (c, kind) => ({
  kind,
  content: c._id,
  partner: c.partner,
  task: c.task?.kind && c.task.kind !== 'none' ? { kind: c.task.kind, ref: c.task.ref } : { kind: 'none' },
  uploadedBy: null,
  source: 'meta_download',
});

/** Save `kind` of file unless somebody saved one meanwhile. */
const keep = async (c, got, kind, filter, set, limits) => {
  const media = await saveBuffer(got.buffer, got.mime, { ...metaOf(c, kind), limits });
  const done = await PartnerContent.updateOne({ _id: c._id, ...filter }, { $set: set(media._id) });
  if (done.modifiedCount) return media;
  await removeMedia([media._id]);
  return null;
};

const busy = new Set();

/** Is the file itself wanted? `unowned`: the team asked to keep a post whose owner nobody knows. */
export const wantsFile = (c, { unowned = false } = {}) =>
  (c.partner ? ['in_review', 'changes', 'approved'].includes(c.status) : unowned && c.status === 'owner_unknown') && ['none', 'task'].includes(c.file?.state ?? 'none') && !c.storyFile;

/** Bring what Meta has for this content: the still always, the file itself once we know whose it is (or when asked). */
export const saveFromMeta = async (contentId, settings, { call = graph, fetchImpl = fetch, unowned = false } = {}) => {
  const key = String(contentId);
  if (busy.has(key)) return null;
  busy.add(key);
  try {
    const c = await PartnerContent.findById(contentId).lean();
    if (!c || c.platform !== 'instagram') return null;
    const limits = settings?.partnersHub?.content?.limits ?? {};
    const wanted = wantsFile(c, { unowned });
    if (!wanted && c.postShot) return null;
    await assertSpace(limits.minFreeGb);
    let fresh;
    const get = async (field, maxMb) => {
      const first = await download(c[field], maxMb, { fetchImpl });
      if (first) return first;
      if (fresh === undefined) fresh = await freshLinks(c, call);
      return fresh?.[field] && fresh[field] !== c[field] ? download(fresh[field], maxMb, { fetchImpl }) : null;
    };
    if (!c.postShot) {
      const still = await get('thumbUrl', 10);
      if (still?.mime.startsWith('image/')) await keep(c, still, 'screenshot', { postShot: null }, (id) => ({ postShot: id }), limits);
    }
    if (!wanted) return null;
    const file = await get('mediaUrl', limits.videoMb ?? 200);
    // A reel's picture is not its video.
    if (!file || (c.format === 'reel' && !file.mime.startsWith('video/'))) return null;
    return await keep(c, file, 'content', { 'file.state': { $in: ['none', 'task'] } }, (id) => ({ 'file.state': 'saved', 'file.mediaFile': id, 'file.mark': null }), limits);
  } catch (error) {
    logger.error(`Could not bring the files of ${key} from Meta: ${error.message}`);
    return null;
  } finally {
    busy.delete(key);
  }
};
