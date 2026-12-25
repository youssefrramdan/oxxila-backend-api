// test/mediaCatalog.test.js: one library over store videos and partner work, and what keeps product pages whole.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import KnowledgeMedia from '../src/models/KnowledgeMedia.js';
import MediaFile from '../src/models/MediaFile.js';
import MediaFolder from '../src/models/MediaFolder.js';
import MediaUpload from '../src/models/MediaUpload.js';
import PartnerCampaign from '../src/models/PartnerCampaign.js';
import PartnerContent from '../src/models/PartnerContent.js';
import PrBatch from '../src/models/PrBatch.js';
import PrRequest from '../src/models/PrRequest.js';
import Product from '../src/models/Product.js';
import User from '../src/models/User.js';
import { listFiles, shareFile, startUpload } from '../src/controllers/media.controller.js';
import { coversWith, fileFilter, fileViews } from '../src/services/mediaCatalog.js';
import { addPiece } from '../src/services/mediaLibrary.js';
import { attachFile, deleteContent, useFile } from '../src/services/partners/content/content.js';
import { withVideos } from '../src/services/partners/knowledge/library.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oxxila-catalog-'));
process.env.PARTNER_MEDIA_DIR = root;
process.env.JWT_REFRESH_SECRET = 'test-secret';
after(() => fs.rmSync(root, { recursive: true, force: true }));

const oid = () => new mongoose.Types.ObjectId();
/** A Mongoose query that answers with `value`, whatever is chained on it. */
const query = (value) => {
  const chain = { then: (done, fail) => Promise.resolve(value).then(done, fail) };
  for (const step of ['select', 'populate', 'lean', 'limit', 'sort', 'skip']) chain[step] = () => chain;
  return chain;
};
const models = [KnowledgeMedia, MediaFile, MediaFolder, PartnerCampaign, PartnerContent, PrBatch, PrRequest, Product, User];
beforeEach(() => {
  for (const model of models) model.find = () => query([]);
  Product.distinct = async () => [];
  Product.exists = async () => null;
});

test('a list holds only the sources this person may open', async () => {
  assert.deepEqual(await fileFilter({ sources: ['store'] }), { $and: [{ kind: { $in: ['store'] } }] });
  assert.deepEqual(await fileFilter({ sources: ['store', 'partners'] }), { $and: [{ kind: { $in: ['store', 'content'] } }] });
});

test('files for a product: its folder, campaigns about it, and requests for it', async () => {
  const [product, folder, campaign, request, content] = [oid(), oid(), oid(), oid(), oid()];
  MediaFolder.find = (filter) => query(filter.product === product ? [{ _id: folder }] : []);
  PartnerCampaign.find = () => query([{ _id: campaign }]);
  PrRequest.find = (filter) => query(filter.product === product ? [{ _id: request }] : []);
  PartnerContent.find = (filter) => query(filter['task.item']?.$in[0] === request ? [{ _id: content }] : []);
  const { $and } = await fileFilter({ sources: ['store', 'partners'], product });
  assert.deepEqual($and[1], { $or: [{ folder: { $in: [folder] } }, { 'task.kind': 'campaign', 'task.ref': { $in: [campaign] } }, { content: { $in: [content] } }] });
});

test('searching by any word asks each model something its own fields accept', async () => {
  const asked = [];
  for (const model of [MediaFolder, User, PartnerCampaign, PrBatch]) {
    model.find = (filter) => {
      asked.push([model.modelName, new mongoose.Query().cast(model, structuredClone(filter))]);
      return query([]);
    };
  }
  const batch = async (keyword) => {
    asked.length = 0;
    await fileFilter({ sources: ['store', 'partners'], keyword });
    assert.equal(asked.length, 4);
    return asked.find(([name]) => name === PrBatch.modelName)[1].$or;
  };
  assert.equal((await batch('سارة')).length, 1);
  assert.deepEqual((await batch(' 12 '))[1], { number: 12 });
});

test('choosing for a product offers videos only and leaves out rejected work', async () => {
  const rejected = oid();
  PartnerContent.find = (filter) => query(filter.status === 'rejected' ? [{ _id: rejected }] : []);
  const { $and } = await fileFilter({ sources: ['partners'], pick: true });
  assert.deepEqual($and.slice(1), [{ mime: /^video\// }, { content: { $nin: [rejected] } }]);
});

test('used and unused files', async () => {
  const shown = oid();
  Product.distinct = async () => [shown];
  assert.deepEqual((await fileFilter({ sources: ['store'], used: 'yes' })).$and[1], { _id: { $in: [shown] } });
  assert.deepEqual((await fileFilter({ sources: ['store'], used: 'no' })).$and[1], { _id: { $nin: [shown] } });
});

test('a file says where it came from and where it is used', async () => {
  const [file, partner, content, product] = [oid(), oid(), oid(), oid()];
  Product.find = () => query([{ _id: product, name: 'Serum', nameAr: 'سيروم', videos: [{ file }] }]);
  User.find = () => query([{ _id: partner, name: 'Mona' }]);
  PartnerContent.find = () => query([{ _id: content, task: { kind: 'none' }, status: 'approved' }]);
  const [view] = await fileViews([{ _id: file, kind: 'content', content, partner, mime: 'video/mp4' }]);
  assert.equal(view.source, 'partners');
  assert.equal(view.partner.name, 'Mona');
  assert.deepEqual(view.products, [{ _id: product, nameEn: 'Serum', nameAr: 'سيروم' }]);
  assert.equal(view.shared, null);
});

const role = (permissions) => ({ role: 'admin', _id: oid(), adminRole: { slug: 'x', isSystem: false, permissions } });
const call = (handler, req) =>
  new Promise((resolve) => {
    const res = { status: () => res, json: (sent) => resolve({ sent }), setHeader: () => res };
    handler(req, res, (error) => resolve({ error }));
  });

test('each permission opens its own source and no other', async () => {
  let asked;
  MediaFile.find = (filter) => {
    asked = filter;
    return query([]);
  };
  MediaFile.countDocuments = async () => 0;
  const kinds = async (permissions, params = {}) => {
    asked = null;
    const { error } = await call(listFiles, { user: role(permissions), query: params });
    return error ? error.statusCode : asked.$and[0].kind.$in;
  };
  assert.deepEqual(await kinds({ products: { read: true } }), ['store']);
  assert.deepEqual(await kinds({ partnerContent: { read: true } }), ['content']);
  assert.deepEqual(await kinds({ products: { read: true }, partnerContent: { read: true } }), ['store', 'content']);
  assert.equal(await kinds({ products: { read: true } }, { source: 'partners' }), 403);
});

test('an upload for partner work needs the partner permission', async () => {
  const { error } = await call(startUpload, { user: role({ products: { update: true } }), body: { content: String(oid()), name: 'a.mp4', size: 5, mime: 'video/mp4' } });
  assert.equal(error.statusCode, 403);
});

test('partner work cannot be shared with the other partners', async () => {
  // findFile looks for store files only.
  MediaFile.findOne = async (filter) => (filter.kind === 'store' ? null : { _id: filter._id, kind: 'content' });
  const { error } = await call(shareFile, { user: role({}), params: { id: String(oid()) }, body: { titleAr: 'فيديو' } });
  assert.equal(error.statusCode, 404);
});

test('a shared video reaches partners with signed addresses; one whose file is gone does not', async () => {
  const file = oid();
  MediaFile.find = () => query([{ _id: file, poster: 'p.jpg', durationSec: 12 }]);
  const rows = await withVideos([{ _id: 1, url: 'https://x/pic.jpg' }, { _id: 2, file }, { _id: 3, file: oid() }]);
  assert.deepEqual(rows.map((row) => row._id), [1, 2]);
  assert.match(rows[1].video.url, new RegExp(`^/media/watch/${file}\\?until=\\d+&key=`));
  assert.match(rows[1].video.poster, /\/poster\?until=/);
});

const contentWith = (fields = {}) => ({ _id: oid(), partner: oid(), task: { kind: 'none' }, status: 'approved', adsConsent: true, file: { state: 'none' }, save: async () => {}, ...fields });

test('a video sent in pieces for partner work becomes the file of that work', async () => {
  const content = contentWith();
  PartnerContent.findOne = async ({ _id }) => (String(_id) === String(content._id) ? content : null);
  MediaUpload.updateOne = async () => ({});
  MediaUpload.deleteOne = async () => ({});
  let saved;
  MediaFile.findOneAndUpdate = async ({ _id }, update) => (saved = { _id, ...update.$setOnInsert });
  const bytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(900, 7)]);
  const upload = { _id: oid(), content: content._id, name: 'reel.mp4', size: bytes.length, mime: 'video/mp4', uploadedBy: oid(), createdAt: new Date('2026-12-01') };
  await addPiece(upload, 0, Readable.from([bytes.subarray(0, 400)]));
  await addPiece(upload, 400, Readable.from([bytes.subarray(400)]));
  assert.equal(saved.kind, 'content');
  assert.equal(String(saved.content), String(content._id));
  assert.equal(content.file.state, 'saved');
  assert.equal(String(content.file.mediaFile), String(upload._id));
});

test('replacing the file of partner work moves the products to the new one', async () => {
  const old = oid();
  const content = contentWith({ file: { state: 'saved', mediaFile: old } });
  const steps = [];
  Product.updateMany = async (filter, update) => steps.push([filter, update]);
  const media = { _id: oid() };
  await useFile(content, media);
  assert.deepEqual(steps[0], [{ 'videos.file': old }, { $set: { 'videos.$[video].file': media._id } }]);
});

test('a picture cannot replace a video that a product shows', async () => {
  Product.exists = async () => ({ _id: oid() });
  const content = contentWith({ file: { state: 'saved', mediaFile: oid() } });
  await assert.rejects(attachFile(content, { mimetype: 'image/png', size: 5 }, { by: oid(), settings: {} }), { code: 'FILE_IN_USE' });
});

test('partner work on a product page cannot be deleted', async () => {
  const file = oid();
  MediaFile.find = () => query([{ _id: file }]);
  Product.find = () => query([{ _id: oid(), name: 'Serum' }]);
  await assert.rejects(deleteContent(contentWith()), (error) => error.code === 'FILE_IN_USE' && /Serum/.test(error.message));
});

test('a library picture knows the campaigns it is the cover of', async () => {
  const picture = { _id: oid(), kind: 'store', mime: 'image/webp', originalName: 'cover.webp' };
  const campaign = { _id: oid(), titleAr: 'حملة', titleEn: 'Campaign', coverImage: `https://api.example.com/api/v1/media/pictures/${picture._id}` };
  let asked;
  PartnerCampaign.find = (filter) => ((asked = filter), query([campaign]));
  const [view] = await fileViews([picture]);
  assert.deepEqual(view.covers.map((cover) => cover.titleAr), ['حملة']);
  assert.ok(new RegExp(asked.coverImage.$regex).test(campaign.coverImage));
  assert.equal((await coversWith())[0].file, String(picture._id));
});

test('the list can show only pictures', async () => {
  const filter = await fileFilter({ sources: ['store'], type: 'picture' });
  assert.ok(filter.$and.some((part) => part.mime?.test('image/png') && !part.mime.test('video/mp4')));
});
