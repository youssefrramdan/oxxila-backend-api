// src/services/partners/content/storage.js
//
// Files of the partner hub live on disk under PARTNER_MEDIA_DIR (never inside the repo, never in git):
//   <root>/YYYY/MM/<mediaFileId>.<ext>     and     <root>/tmp for uploads still being checked.
// Served only through the API (admin read / the owner partner), with Range support for video.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import multer from 'multer';
import MediaFile from '../../../models/MediaFile.js';
import Product from '../../../models/Product.js';
import ApiError from '../../../utils/apiError.js';
import logger from '../../../config/logger.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export const MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heic',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
};
const PDF = 'application/pdf';
const extOf = (mime) => (mime === PDF ? '.pdf' : MIME_EXT[mime] ?? '');
export const isVideo = (mime) => String(mime).startsWith('video/');
export const isImage = (mime) => String(mime).startsWith('image/');

/** The media folder. Default: ../partner-media next to the repo. Refuses a folder inside the repo. */
export const mediaRoot = () => {
  const root = path.resolve(process.env.PARTNER_MEDIA_DIR || path.join(REPO, '..', 'partner-media'));
  const rel = path.relative(REPO, root);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error('PARTNER_MEDIA_DIR must be outside the code folder');
  return root;
};

const tmpDir = () => path.join(mediaRoot(), 'tmp');

/** Free bytes on the disk that holds the media folder (null when the system cannot tell). */
export const freeBytes = async () => {
  try {
    fs.mkdirSync(mediaRoot(), { recursive: true });
    const s = await fs.promises.statfs(mediaRoot());
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
};

/** 507 DISK_FULL when less than `minFreeGb` is left. */
export const assertSpace = async (minFreeGb) => {
  const free = await freeBytes();
  if (free !== null && free < (minFreeGb ?? 5) * 1024 ** 3) throw new ApiError('The server disk is full', 507, { code: 'DISK_FULL' });
};

const uploadErrors = (error) => {
  if (error instanceof ApiError) return error;
  if (error?.code === 'LIMIT_FILE_SIZE') return new ApiError('The file is too big', 413, { code: 'FILE_TOO_BIG' });
  if (error?.code === 'LIMIT_UNEXPECTED_FILE' || error?.code === 'LIMIT_FILE_COUNT') return new ApiError('Unexpected file', 400, { code: 'BAD_UPLOAD' });
  return error;
};

/**
 * Express middleware: reads the multipart form into temp files (req.files[field][0]).
 * `fields`: ['file'] for one of each, or { statShots: 4, story: 1 }. `pdf`: PDFs are allowed too. Non-multipart requests pass through untouched.
 */
export const receiveFiles = (fields, getSettings, { pdf = false } = {}) => async (req, res, next) => {
  const allowed = Array.isArray(fields) ? Object.fromEntries(fields.map((name) => [name, 1])) : fields;
  try {
    if (!String(req.headers['content-type'] || '').startsWith('multipart/')) return next();
    const settings = await getSettings();
    const limits = settings.partnersHub?.content?.limits ?? {};
    await assertSpace(limits.minFreeGb);
    fs.mkdirSync(tmpDir(), { recursive: true });
    const upload = multer({
      storage: multer.diskStorage({ destination: (r, f, cb) => cb(null, tmpDir()), filename: (r, f, cb) => cb(null, `${crypto.randomUUID()}.part`) }),
      limits: { fileSize: (limits.videoMb ?? 200) * 1024 * 1024, files: Object.values(allowed).reduce((sum, n) => sum + n, 0), fields: 30 },
      fileFilter: (r, file, cb) => (MIME_EXT[file.mimetype] || (pdf && file.mimetype === PDF) ? cb(null, true) : cb(new ApiError('This file type is not allowed', 415, { code: 'BAD_FILE_TYPE' }))),
    }).fields(Object.entries(allowed).map(([name, maxCount]) => ({ name, maxCount })));
    // Whatever the handler leaves in the temp folder is removed when the response ends.
    res.on('close', () => discardUploads(req));
    upload(req, res, (error) => {
      if (error) {
        discardUploads(req);
        return next(uploadErrors(error));
      }
      return next();
    });
  } catch (error) {
    return next(error);
  }
};

/** The temp file the middleware wrote for a field, or null. */
export const uploaded = (req, field) => req.files?.[field]?.[0] ?? null;

/** Every temp file of a field. */
export const uploadedAll = (req, field) => req.files?.[field] ?? [];

/** Remove temp files nobody claimed (call on any error). */
export const discardUploads = (req) => {
  for (const list of Object.values(req.files ?? {})) for (const f of list) fs.rm(f.path, { force: true }, () => {});
};

const sizeLimitMb = (kind, mime, limits) => {
  if (isVideo(mime)) return limits.videoMb ?? 200;
  if (kind === 'screenshot' || kind === 'problem') return limits.screenshotMb ?? 10;
  return limits.imageMb ?? 15;
};

/** Validate one temp upload against the per-kind rules (before anything is saved). */
export const checkUpload = (file, kind, limits) => {
  if (['screenshot', 'problem'].includes(kind) && !isImage(file.mimetype)) throw new ApiError('Send a picture', 415, { code: 'BAD_FILE_TYPE' });
  if (file.size > sizeLimitMb(kind, file.mimetype, limits) * 1024 * 1024) throw new ApiError('The file is too big', 413, { code: 'FILE_TOO_BIG' });
};

const RECEIPT_MB = 10;
const SIGNATURES = { 'image/jpeg': (b) => b.subarray(0, 3).toString('hex') === 'ffd8ff', 'image/png': (b) => b.subarray(0, 4).toString('hex') === '89504e47', 'image/webp': (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP', [PDF]: (b) => b.toString('latin1', 0, 5) === '%PDF-' };

/** A transfer receipt: a picture any browser shows, or a PDF, and really what it says it is. */
export const checkReceipt = async (file) => {
  if (file.size > RECEIPT_MB * 1024 * 1024) throw new ApiError('The file is too big', 413, { code: 'FILE_TOO_BIG', details: { maxMb: RECEIPT_MB } });
  const handle = await fs.promises.open(file.path);
  const { buffer } = await handle.read(Buffer.alloc(12), 0, 12, 0).finally(() => handle.close());
  if (!SIGNATURES[file.mimetype]?.(buffer)) throw new ApiError('Send a picture (JPG, PNG, WebP) or a PDF', 415, { code: 'BAD_FILE_TYPE' });
};

/** Where a new file is kept, relative to the media folder. */
export const newMediaPath = (id, mime, now = new Date()) =>
  path.posix.join(String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, '0'), `${id}${extOf(mime)}`);

/** Move a temp upload to its final place and record it. Returns the MediaFile doc. */
export const saveUpload = async (file, { kind, content = null, partner = null, task = { kind: 'none' }, uploadedBy = null, source, limits = {} }) => {
  checkUpload(file, kind, limits);
  const _id = new mongoose.Types.ObjectId();
  const rel = newMediaPath(_id, file.mimetype);
  const target = path.join(mediaRoot(), rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    await fs.promises.rename(file.path, target);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fs.promises.copyFile(file.path, target);
    await fs.promises.rm(file.path, { force: true });
  }
  try {
    return await MediaFile.create({ _id, kind, content, partner, task, originalName: String(file.originalname || '').slice(0, 200), mime: file.mimetype, size: file.size, path: rel, uploadedBy, source });
  } catch (error) {
    await fs.promises.rm(target, { force: true });
    throw error;
  }
};

/** Save bytes already in memory / a stream we downloaded (Meta). */
export const saveBuffer = async (buffer, mime, meta) => {
  fs.mkdirSync(tmpDir(), { recursive: true });
  const temp = path.join(tmpDir(), `${crypto.randomUUID()}.part`);
  await fs.promises.writeFile(temp, buffer);
  return saveUpload({ path: temp, size: buffer.length, mimetype: mime, originalname: meta.originalName ?? '' }, meta);
};

/** The file of a record on disk; `file: 'poster'` for its still picture. */
export const absolute = (media, file = 'path') => {
  const root = mediaRoot();
  const full = path.resolve(root, media[file]);
  if (!full.startsWith(root + path.sep)) throw new ApiError('Not found', 404, { code: 'NOT_FOUND' });
  return full;
};

/** Copy a saved file to a new record (the partner's story becomes the library file). */
export const copyMedia = async (media, meta) => {
  fs.mkdirSync(tmpDir(), { recursive: true });
  const temp = path.join(tmpDir(), `${crypto.randomUUID()}.part`);
  await fs.promises.copyFile(absolute(media), temp);
  return saveUpload({ path: temp, size: media.size, mimetype: media.mime, originalname: media.originalName }, meta);
};

export const readFileBytes = (media) => fs.promises.readFile(absolute(media));

/** Delete files from disk and their records, and take them off the product pages that show them. */
export const removeMedia = async (ids) => {
  const list = await MediaFile.find({ _id: { $in: ids.filter(Boolean) } });
  const shown = list.filter((m) => ['content', 'store'].includes(m.kind)).map((m) => m._id);
  if (shown.length) await Product.updateMany({ 'videos.file': { $in: shown } }, { $pull: { videos: { file: { $in: shown } } } });
  for (const m of list) {
    try {
      await fs.promises.rm(absolute(m), { force: true });
      if (m.poster) await fs.promises.rm(absolute(m, 'poster'), { force: true });
    } catch (error) {
      logger.error(`Could not remove media file ${m._id}: ${error.message}`);
    }
  }
  await MediaFile.deleteMany({ _id: { $in: list.map((m) => m._id) } });
  return list.length;
};

/** Viewers leave videos halfway all the time: that closes the file and is not an error. */
const send = async (stream, res) => {
  try {
    await pipeline(stream, res);
  } catch (error) {
    if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error;
  }
};

/** Stream a file with Range support. `download`: attachment with the original name. */
export const streamMedia = async (req, res, media, { download = false, cacheControl = 'private, max-age=300' } = {}) => {
  const full = absolute(media);
  let stat;
  try {
    stat = await fs.promises.stat(full);
  } catch {
    throw new ApiError('The file is missing on the server', 404, { code: 'FILE_MISSING' });
  }
  const total = stat.size;
  res.setHeader('Content-Type', media.mime);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', cacheControl);
  if (download) {
    const name = (media.originalName || `${media._id}${extOf(media.mime)}`).replace(/[^\w.\- ()\u0600-\u06FF]/g, '_');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : total - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : total - 1;
    start = Math.max(0, start);
    end = Math.min(total - 1, end);
    if (!(start <= end) || start >= total) {
      res.status(416).setHeader('Content-Range', `bytes */${total}`);
      return res.end();
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', end - start + 1);
    return send(fs.createReadStream(full, { start, end }), res);
  }
  res.setHeader('Content-Length', total);
  return send(fs.createReadStream(full), res);
};

/** Stream a zip of files: [{ media, name }]. */
export const zipMedia = async (res, items, zipName) => {
  const { default: archiver } = await import('archiver');
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}.zip`);
  const zip = archiver('zip', { store: true });
  zip.on('error', (error) => {
    logger.error(`Zip failed: ${error.message}`);
    res.destroy(error);
  });
  zip.pipe(res);
  const seen = new Set();
  for (const { media, name } of items) {
    let entry = name;
    for (let i = 2; seen.has(entry); i += 1) entry = name.replace(/(\.\w+)?$/, `-${i}$1`);
    seen.add(entry);
    zip.file(absolute(media), { name: entry });
  }
  await zip.finalize();
};
