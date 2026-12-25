// src/services/mediaLibrary.js: the store's media library. Videos and pictures arrive in pieces, in order, and
// each piece is added to a part file: after a cut the browser asks how much arrived and goes on from there.
//   <media folder>/uploads/<id>.part  →  <media folder>/YYYY/MM/<id>.<ext>
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import MediaFile from '../models/MediaFile.js';
import MediaUpload from '../models/MediaUpload.js';
import ApiError from '../utils/apiError.js';
import { absolute, freeBytes, mediaRoot, newMediaPath } from './partners/content/storage.js';

const MB = 1024 * 1024;
export const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];
/** The store's own pictures (campaign covers). No SVG: it can carry scripts, and these open without a login. */
export const PICTURE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_PICTURE_MB = 15;
export const MAX_FILE_MB = 1024;
export const PIECE_BYTES = 2 * MB;
export const MAX_PIECE_BYTES = 16 * MB;
export const MAX_POSTER_BYTES = MB;
export const KEEP_UNFINISHED_DAYS = 7;
const KEEP_FREE_BYTES = 5 * 1024 * MB;

const partPath = (id) => path.join(mediaRoot(), 'uploads', `${id}.part`);

/** Bytes of an upload that are safely on disk. */
export const receivedOf = async (id) => {
  try {
    return (await fs.promises.stat(partPath(id))).size;
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
};

/** Start an upload, or carry on with the one this person left unfinished for the same file. */
export const openUpload = async ({ folder = null, content = null, name, size, mime, lastModified = 0, width = null, height = null, durationSec = null, uploadedBy, source = 'admin_upload' }) => {
  const picture = PICTURE_TYPES.includes(mime);
  if (picture && content) throw new ApiError('Send a video for this content', 415, { code: 'BAD_FILE_TYPE' });
  const most = picture ? MAX_PICTURE_MB : MAX_FILE_MB;
  if (size > most * MB) throw new ApiError(`A ${picture ? 'picture' : 'video'} can be up to ${most} MB`, 413, { code: 'FILE_TOO_BIG' });
  const left = await MediaUpload.findOneAndUpdate({ uploadedBy, name, size, mime, lastModified, ...(source === 'partner_upload' ? { source, content } : {}) }, { $set: { folder, content, lastPieceAt: new Date() } }, { returnDocument: 'after' });
  if (left) return left;
  const free = await freeBytes();
  if (free !== null && free - size < KEEP_FREE_BYTES) throw new ApiError('The server disk is full', 507, { code: 'DISK_FULL' });
  return MediaUpload.create({ folder, content, name, size, mime, lastModified, width, height, durationSec, uploadedBy, source });
};

const readPart = async (handle, from, length) => {
  const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, from);
  return buffer.subarray(0, bytesRead);
};

/** What the bytes say, whatever the file is called. */
export const inspectVideo = async (file) => {
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const head = await readPart(handle, 0, Math.min(size, MB));
    const isMp4 = ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(head.toString('latin1', 4, 8));
    const isWebm = head.length > 3 && head.readUInt32BE(0) === 0x1a45dfa3;
    // The codec is named in the index, which sits at the start or at the end of the file.
    const tail = size > MB ? await readPart(handle, Math.max(MB, size - 4 * MB), Math.min(size - MB, 4 * MB)) : Buffer.alloc(0);
    return { isVideo: isMp4 || isWebm, hevc: isMp4 && [head, tail].some((part) => part.includes('hvc1') || part.includes('hev1')) };
  } finally {
    await handle.close();
  }
};

/** The type of picture the first bytes say, or null. */
export const inspectPicture = async (file) => {
  const handle = await fs.promises.open(file, 'r');
  try {
    const head = await readPart(handle, 0, 12);
    const text = head.toString('latin1');
    if (text.startsWith('\xff\xd8\xff')) return 'image/jpeg';
    if (text.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
    return text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP' ? 'image/webp' : null;
  } finally {
    await handle.close();
  }
};

/** Every byte is here: check it, move it into the library and record it. Safe to run again after a crash. */
const finish = async (upload) => {
  const part = partPath(upload._id);
  const picture = PICTURE_TYPES.includes(upload.mime);
  // A .png that is really a JPEG is kept as what it is.
  const mime = picture ? await inspectPicture(part) : upload.mime;
  const { isVideo, hevc } = picture ? { isVideo: false, hevc: false } : await inspectVideo(part);
  if (picture ? !mime : !isVideo) {
    await dropUpload(upload._id);
    throw new ApiError(`This file is not a ${picture ? 'picture' : 'video'}`, 415, { code: 'BAD_FILE_TYPE' });
  }
  // A partner's video also belongs to their content (loaded here only: most uploads never need it).
  const partners = upload.content ? await import('./partners/content/content.js') : null;
  const owner = partners ? await partners.contentForFile(upload.content) : null;
  const allowed = owner && (upload.source !== 'partner_upload' || partners.partnerMaySendFile(owner, owner.file?.mediaFile ? await MediaFile.findById(owner.file.mediaFile).select('source').lean() : null));
  if (partners && !allowed) {
    await dropUpload(upload._id);
    throw new ApiError('This content cannot take a file now', 409, { code: 'BAD_STATE' });
  }
  const rel = newMediaPath(upload._id, mime, upload.createdAt);
  const target = path.join(mediaRoot(), rel);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  // The record first: if the move then fails, the part file is still there and the next call repeats it.
  const file = await MediaFile.findOneAndUpdate(
    { _id: upload._id },
    { $setOnInsert: { ...(owner ? partners.fileFields(owner) : { kind: 'store', folder: upload.folder }), originalName: upload.name, mime, size: upload.size, path: rel, width: upload.width, height: upload.height, durationSec: upload.durationSec, uploadedBy: upload.uploadedBy, source: upload.source ?? 'admin_upload', hevc } },
    { upsert: true, returnDocument: 'after' }
  );
  await fs.promises.rename(part, target);
  if (owner) await partners.useFile(owner, file);
  await MediaUpload.deleteOne({ _id: upload._id });
  return file;
};

const writing = new Map(); // upload id → the request adding to it now

/**
 * Add one piece. `offset` must be exactly what has arrived so far, otherwise the answer says where to go on from.
 * A cut connection keeps the bytes that got through. Returns { received, file } (`file` once complete).
 */
export const addPiece = async (upload, offset, req) => {
  const id = String(upload._id);
  if (writing.has(id)) {
    // The browser gave up on that request and came back; it may still look open from here.
    writing.get(id).destroy();
    throw new ApiError('The previous piece is still being saved', 409, { code: 'UPLOAD_BUSY' });
  }
  writing.set(id, req);
  try {
    const part = partPath(id);
    let received = await receivedOf(id);
    if (offset !== received) throw new ApiError('Continue from where the upload stopped', 409, { code: 'WRONG_OFFSET', details: { received } });
    const room = Math.min(MAX_PIECE_BYTES, upload.size - received);
    let taken = 0;
    const limit = new Transform({
      transform(chunk, _encoding, done) {
        taken += chunk.length;
        if (taken > room) done(new ApiError('This piece is too big', 413, { code: 'PIECE_TOO_BIG' }));
        else done(null, chunk);
      },
    });
    await fs.promises.mkdir(path.dirname(part), { recursive: true });
    await pipeline(req, limit, fs.createWriteStream(part, { flags: 'a' }));
    received = await receivedOf(id);
    await MediaUpload.updateOne({ _id: id }, { $set: { lastPieceAt: new Date() } });
    return { received, file: received === upload.size ? await finish(upload) : null };
  } finally {
    writing.delete(id);
  }
};

/** Where an upload stands. A finished one answers with its file, in case the last answer never reached the browser. */
export const uploadState = async (id, uploadedBy) => {
  const upload = await MediaUpload.findOne({ _id: id, uploadedBy });
  if (!upload) return { file: await MediaFile.findOne({ _id: id, uploadedBy, kind: { $in: ['store', 'content'] } }) };
  const received = await receivedOf(id);
  // All bytes arrived but the server stopped before recording the file.
  if (received === upload.size && !writing.has(String(id))) return { file: await finish(upload) };
  return { upload, received };
};

export const dropUpload = async (id) => {
  writing.get(String(id))?.destroy();
  await MediaUpload.deleteOne({ _id: id });
  await fs.promises.rm(partPath(id), { force: true });
};

/** Clear uploads nobody came back to. */
export const clearAbandonedUploads = async (now = new Date()) => {
  const old = await MediaUpload.find({ lastPieceAt: { $lt: new Date(+now - KEEP_UNFINISHED_DAYS * 24 * 3600 * 1000) } }).select('_id').lean();
  for (const { _id } of old) await dropUpload(_id);
  return old.length;
};

/** Save the still picture shown before a video plays. */
export const savePoster = async (file, jpeg) => {
  if (!Buffer.isBuffer(jpeg) || jpeg.length < 4 || jpeg.readUInt16BE(0) !== 0xffd8) throw new ApiError('Send a JPEG picture', 415, { code: 'BAD_FILE_TYPE' });
  const poster = `${file.path}.poster.jpg`;
  await fs.promises.writeFile(absolute({ poster }, 'poster'), jpeg);
  file.poster = poster;
  await file.save();
};

// ── Links a <video> can open. It cannot send the login header, so the address carries a short-lived signature. ──

const LINK_HOURS = 6;
const sign = (id, until) => {
  const secret = process.env.JWT_REFRESH_SECRET;
  if (!secret) throw new Error('JWT_REFRESH_SECRET is not set');
  return crypto.createHmac('sha256', secret).update(`media-link:${id}:${until}`).digest('base64url');
};

/** `what`: 'video' (the file itself, pictures too) or 'poster'. */
export const watchLink = (id, what = 'video', now = Date.now()) => {
  // Rounded, so the address stays the same for a while and the browser can reuse what it loaded.
  const hour = 3600 * 1000;
  const until = Math.ceil(now / hour) * hour + LINK_HOURS * hour;
  return `/media/watch/${id}${what === 'poster' ? '/poster' : ''}?until=${until}&key=${sign(id, until)}`;
};

export const isWatchLink = (id, until, key, now = Date.now()) => {
  if (!(Number(until) > now)) return false;
  const expected = Buffer.from(sign(id, Number(until)));
  const actual = Buffer.from(String(key ?? ''));
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
};
