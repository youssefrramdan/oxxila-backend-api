// src/controllers/media.controller.js: the store's media library in the dashboard.
import asyncHandler from 'express-async-handler';
import KnowledgeMedia from '../models/KnowledgeMedia.js';
import MediaFile from '../models/MediaFile.js';
import MediaFolder from '../models/MediaFolder.js';
import MediaUpload from '../models/MediaUpload.js';
import Product from '../models/Product.js';
import { coversWith, fileView, listLibrary } from '../services/mediaCatalog.js';
import { MAX_FILE_MB, PICTURE_TYPES, PIECE_BYTES, addPiece, dropUpload, isWatchLink, openUpload, receivedOf, savePoster, uploadState, watchLink } from '../services/mediaLibrary.js';
import { contentForFile } from '../services/partners/content/content.js';
import { removeMedia, streamMedia } from '../services/partners/content/storage.js';
import { forgetLibrary } from '../services/partners/knowledge/library.js';
import { userHasPermission } from '../utils/adminRole.js';
import { logAdminCreate, logAdminDelete, logAdminUpdate, stampAuditFields } from '../utils/adminActivity.js';
import ApiError from '../utils/apiError.js';
import sendResponse from '../utils/apiResponse.js';

const PAGE = 24;
const LOG = { tab: 'products', resourceType: 'media library' };

/** The sources this person may open: the store's videos with the products permission, partner work with partnerContent. */
const PERMISSION = { store: 'products', partners: 'partnerContent' };
const may = (req, source, action) => userHasPermission(req.user, PERMISSION[source], action);
const assertMay = (req, source, action) => {
  if (!may(req, source, action)) throw new ApiError(`You do not have permission to ${action} on "${PERMISSION[source]}"`, 403);
};

const uploadView = async (upload) => ({ _id: upload._id, folder: upload.folder, content: upload.content, name: upload.name, size: upload.size, received: await receivedOf(upload._id), lastPieceAt: upload.lastPieceAt });

const findFolder = async (id) => {
  const folder = await MediaFolder.findById(id);
  if (!folder) throw new ApiError('Folder not found', 404);
  return folder;
};
const findFile = async (id) => {
  const file = await MediaFile.findOne({ _id: id, kind: 'store' });
  if (!file) throw new ApiError('File not found', 404);
  return file;
};

/** @route GET /api/v1/media/folders */
export const listFolders = asyncHandler(async (_req, res) => {
  const [folders, totals] = await Promise.all([
    MediaFolder.find().sort({ updatedAt: -1 }).lean(),
    MediaFile.aggregate([{ $match: { kind: 'store' } }, { $group: { _id: '$folder', files: { $sum: 1 }, size: { $sum: '$size' } } }]),
  ]);
  const of = new Map(totals.map((row) => [String(row._id), row]));
  sendResponse(res, {
    message: 'Media folders',
    data: folders.map(({ _id, name, updatedAt }) => ({ _id, name, updatedAt, files: of.get(String(_id))?.files ?? 0, size: of.get(String(_id))?.size ?? 0 })),
  });
});

/**
 * @route POST /api/v1/media/folders { name, product? }. The same name again gives the folder that has it;
 * with `product`, the folder that product already has, whatever it is called now.
 */
export const createFolder = asyncHandler(async (req, res) => {
  const { name, product = null } = req.body;
  if (product && !(await Product.exists({ _id: product }))) throw new ApiError('Product not found', 404);
  const own = product ? await MediaFolder.findOne({ product }) : null;
  const existing = own ?? (await MediaFolder.findOne({ name }));
  if (existing) {
    if (product && !existing.product) {
      existing.product = product;
      await existing.save();
    }
    return sendResponse(res, { message: 'Folder already there', data: existing });
  }
  const folder = await MediaFolder.create({ name, product, createdBy: req.user._id });
  logAdminCreate(req, { ...LOG, doc: folder });
  return sendResponse(res, { statusCode: 201, message: 'Folder created', data: folder });
});

/** @route PUT /api/v1/media/folders/:id { name } */
export const renameFolder = asyncHandler(async (req, res) => {
  const folder = await findFolder(req.params.id);
  if (await MediaFolder.exists({ name: req.body.name, _id: { $ne: folder._id } })) throw new ApiError('Another folder has this name', 409);
  const previous = folder.toObject();
  folder.name = req.body.name;
  await folder.save();
  logAdminUpdate(req, { ...LOG, doc: folder, previous });
  sendResponse(res, { message: 'Folder renamed', data: folder });
});

/** @route DELETE /api/v1/media/folders/:id, only when empty */
export const deleteFolder = asyncHandler(async (req, res) => {
  const folder = await findFolder(req.params.id);
  if ((await MediaFile.exists({ folder: folder._id })) || (await MediaUpload.exists({ folder: folder._id }))) {
    throw new ApiError('Move or delete the videos in this folder first', 409, { code: 'FOLDER_NOT_EMPTY' });
  }
  await folder.deleteOne();
  logAdminDelete(req, { ...LOG, doc: folder });
  sendResponse(res, { message: 'Folder deleted' });
});

/**
 * Every library file, or one source of it.
 * @route GET /api/v1/media/files?source=store|partners&folder=&keyword=&product=&used=yes|no&type=picture|video&pick=1&page=
 */
export const listFiles = asyncHandler(async (req, res) => {
  const { source, folder, keyword, product, used, type, pick } = req.query;
  const sources = (source ? [source] : Object.keys(PERMISSION)).filter((key) => may(req, key, 'read'));
  if (!sources.length) throw new ApiError('You do not have permission to open these files', 403);
  const data = await listLibrary({ sources, folder, keyword, product, used, type, pick: pick === '1' }, { page: Number(req.query.page) || 1, limit: PAGE });
  sendResponse(res, { message: 'Media files', data });
});

/** @route PUT /api/v1/media/files/:id { name?, folder? } */
export const updateFile = asyncHandler(async (req, res) => {
  const file = await findFile(req.params.id);
  if (req.body.folder) file.folder = (await findFolder(req.body.folder))._id;
  if (req.body.name) file.originalName = req.body.name;
  await file.save();
  logAdminUpdate(req, { ...LOG, doc: file, resourceLabel: file.originalName });
  sendResponse(res, { message: 'File updated', data: await fileView(file) });
});

/** @route DELETE /api/v1/media/files/:id, only when no product shows it and no campaign has it as its cover */
export const deleteFile = asyncHandler(async (req, res) => {
  const file = await findFile(req.params.id);
  const used = await Product.find({ 'videos.file': file._id }).select('name').lean();
  if (used.length) throw new ApiError(`This video is on: ${used.map((product) => product.name).join(', ')}. Take it off first.`, 409, { code: 'FILE_IN_USE' });
  const covers = await coversWith([file._id]);
  if (covers.length) throw new ApiError(`This picture is the cover of: ${covers.map((cover) => cover.titleAr).join(', ')}. Change it there first.`, 409, { code: 'FILE_IN_USE' });
  await removeMedia([file._id]);
  await KnowledgeMedia.deleteMany({ file: file._id });
  forgetLibrary();
  logAdminDelete(req, { ...LOG, doc: { _id: file._id, name: file.originalName } });
  sendResponse(res, { message: 'File deleted' });
});

/** @route PUT /api/v1/media/files/:id/poster (image/jpeg body) */
export const setPoster = asyncHandler(async (req, res) => {
  const file = await MediaFile.findOne({ _id: req.params.id, kind: { $in: ['store', 'content'] } });
  if (!file) throw new ApiError('File not found', 404);
  assertMay(req, file.kind === 'store' ? 'store' : 'partners', 'update');
  await savePoster(file, req.body);
  sendResponse(res, { message: 'Picture saved', data: await fileView(file) });
});

// ── Sharing a store video with the partners: it joins the media of their knowledge center ──

const SHARE_LOG = { tab: 'knowledge', resourceType: 'knowledge video' };

/** @route PUT /api/v1/media/files/:id/share { product?, titleAr, titleEn? } */
export const shareFile = asyncHandler(async (req, res) => {
  const file = await findFile(req.params.id);
  if (!file.mime.startsWith('video/')) throw new ApiError('Only videos can be shared', 415, { code: 'BAD_FILE_TYPE' });
  const { product = null, titleAr, titleEn = '' } = req.body;
  if (product && !(await Product.exists({ _id: product }))) throw new ApiError('Choose a product from the list', 400, { code: 'NO_PRODUCT' });
  const last = await KnowledgeMedia.findOne({ archivedAt: null }).sort({ order: -1 }).select('order').lean();
  const share = (await KnowledgeMedia.findOne({ file: file._id })) ?? new KnowledgeMedia({ file: file._id });
  const isCreate = share.isNew || Boolean(share.archivedAt);
  if (isCreate) share.set({ archivedAt: null, visibility: 'partners', order: (last?.order ?? 0) + 1 });
  share.set({ product: product || null, titleAr, titleEn, width: file.width, height: file.height, bytes: file.size });
  stampAuditFields(share, req, { isCreate });
  await share.save();
  forgetLibrary();
  (isCreate ? logAdminCreate : logAdminUpdate)(req, { ...SHARE_LOG, doc: share, resourceLabel: titleAr });
  sendResponse(res, { message: 'Shared with the partners', data: await fileView(file) });
});

/** @route DELETE /api/v1/media/files/:id/share */
export const unshareFile = asyncHandler(async (req, res) => {
  const file = await findFile(req.params.id);
  const share = await KnowledgeMedia.findOneAndUpdate({ file: file._id, archivedAt: null }, { $set: { archivedAt: new Date(), updatedBy: req.user._id } }).lean();
  forgetLibrary();
  if (share) logAdminDelete(req, { ...SHARE_LOG, doc: share, resourceLabel: share.titleAr });
  sendResponse(res, { message: 'No longer shared', data: await fileView(file) });
});

// ── Uploading in pieces ──

/** @route GET /api/v1/media/uploads: the ones this person has not finished */
export const listUploads = asyncHandler(async (req, res) => {
  const uploads = await MediaUpload.find({ uploadedBy: req.user._id }).sort({ lastPieceAt: -1 }).limit(20).lean();
  sendResponse(res, { message: 'Unfinished uploads', data: await Promise.all(uploads.map(uploadView)) });
});

/** @route POST /api/v1/media/uploads { folder | content, name, size, mime, lastModified?, width?, height?, duration? } */
export const startUpload = asyncHandler(async (req, res) => {
  const { name, size, mime, lastModified, width, height, duration } = req.body;
  let target;
  if (req.body.content) {
    assertMay(req, 'partners', 'update');
    const content = await contentForFile(req.body.content);
    if (!content) throw new ApiError('This content cannot take a file now', 409, { code: 'BAD_STATE' });
    target = { content: content._id };
  } else {
    assertMay(req, 'store', 'update');
    target = { folder: (await findFolder(req.body.folder))._id };
  }
  const upload = await openUpload({ ...target, name, size, mime, lastModified, width, height, durationSec: duration, uploadedBy: req.user._id });
  if (target.folder) await MediaFolder.updateOne({ _id: target.folder }, { $set: { updatedAt: new Date() } });
  sendResponse(res, { statusCode: 201, message: 'Upload ready', data: { upload: await uploadView(upload), pieceBytes: PIECE_BYTES, maxFileMb: MAX_FILE_MB } });
});

/** @route GET /api/v1/media/uploads/:id: where to go on from */
export const getUpload = asyncHandler(async (req, res) => {
  const { upload, received, file } = await uploadState(req.params.id, req.user._id);
  if (!upload && !file) throw new ApiError('This upload is no longer on the server', 404, { code: 'UPLOAD_GONE' });
  sendResponse(res, { message: 'Upload state', data: { received: received ?? file.size, file: file ? await fileView(file) : null } });
});

/** @route PUT /api/v1/media/uploads/:id?offset= (application/octet-stream body) */
export const putPiece = asyncHandler(async (req, res) => {
  const upload = await MediaUpload.findOne({ _id: req.params.id, uploadedBy: req.user._id });
  if (!upload) throw new ApiError('This upload is no longer on the server', 404, { code: 'UPLOAD_GONE' });
  let result;
  try {
    result = await addPiece(upload, Number(req.query.offset), req);
  } catch (error) {
    // The connection broke halfway: nobody is there to answer, and what arrived is kept.
    if (req.destroyed && !req.complete) return;
    throw error;
  }
  const { received, file } = result;
  if (file) logAdminCreate(req, { ...LOG, doc: file, resourceLabel: file.originalName });
  sendResponse(res, { message: file ? 'Upload complete' : 'Piece saved', data: { received, file: file ? await fileView(file) : null } });
});

/** @route DELETE /api/v1/media/uploads/:id */
export const cancelUpload = asyncHandler(async (req, res) => {
  if (await MediaUpload.exists({ _id: req.params.id, uploadedBy: req.user._id })) await dropUpload(req.params.id);
  sendResponse(res, { message: 'Upload cancelled' });
});

/** @route GET /api/v1/media/watch/:id and /watch/:id/poster ?until=&key=&download=1 : opened by a <video>, so the signature is the login */
export const watch = (what) =>
  asyncHandler(async (req, res) => {
    if (!isWatchLink(req.params.id, req.query.until, req.query.key)) throw new ApiError('This link has expired', 403);
    const file = await MediaFile.findOne({ _id: req.params.id, kind: { $in: ['store', 'content'] } }).lean();
    if (!file || (what === 'poster' && !file.poster)) throw new ApiError('File not found', 404);
    await streamMedia(req, res, what === 'poster' ? { path: file.poster, mime: 'image/jpeg' } : file, { download: req.query.download === '1' });
  });

/** @route GET /api/v1/media/pictures/:id : a store picture at an address that never changes, for covers partners see too. */
export const openPicture = asyncHandler(async (req, res) => {
  const file = await MediaFile.findOne({ _id: req.params.id, kind: 'store', mime: { $in: PICTURE_TYPES } }).lean();
  if (!file) throw new ApiError('File not found', 404);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  await streamMedia(req, res, file, { cacheControl: 'public, max-age=604800' });
});
