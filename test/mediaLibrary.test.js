// test/mediaLibrary.test.js: uploads in pieces, and the links that play a video.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import MediaFile from '../src/models/MediaFile.js';
import MediaUpload from '../src/models/MediaUpload.js';
import { addPiece, inspectVideo, isWatchLink, openUpload, receivedOf, uploadState, watchLink } from '../src/services/mediaLibrary.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oxxila-media-'));
process.env.PARTNER_MEDIA_DIR = root;
process.env.JWT_REFRESH_SECRET = 'test-secret';
after(() => fs.rmSync(root, { recursive: true, force: true }));

const video = (codec = 'avc1') => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(3000, 7), Buffer.from(codec), Buffer.alloc(500, 1)]);
const owner = new mongoose.Types.ObjectId();
let uploads;
let files;

beforeEach(() => {
  uploads = new Map();
  files = new Map();
  MediaUpload.updateOne = async () => ({});
  MediaUpload.deleteOne = async ({ _id }) => uploads.delete(String(_id));
  MediaUpload.findOne = async ({ _id }) => uploads.get(String(_id)) ?? null;
  MediaFile.findOne = async ({ _id }) => files.get(String(_id)) ?? null;
  MediaFile.findOneAndUpdate = async ({ _id }, update) => {
    const file = { _id, ...update.$setOnInsert };
    files.set(String(_id), file);
    return file;
  };
});

const start = (size) => {
  const upload = { _id: new mongoose.Types.ObjectId(), folder: owner, name: 'clip.mp4', size, mime: 'video/mp4', uploadedBy: owner, createdAt: new Date('2026-12-01') };
  uploads.set(String(upload._id), upload);
  return upload;
};
const body = (bytes) => Readable.from([bytes]);

test('pieces add up to exactly the file that was sent', async () => {
  const bytes = video();
  const upload = start(bytes.length);
  assert.deepEqual(await addPiece(upload, 0, body(bytes.subarray(0, 1000))), { received: 1000, file: null });
  const { file } = await addPiece(upload, 1000, body(bytes.subarray(1000)));
  assert.equal(file.path, `2026/12/${upload._id}.mp4`);
  assert.deepEqual(fs.readFileSync(path.join(root, file.path)), bytes);
  assert.equal(uploads.size, 0);
  assert.equal(await receivedOf(upload._id), 0);
});

test('a cut connection keeps what arrived and the upload goes on from there', async () => {
  const bytes = video();
  const upload = start(bytes.length);
  const cut = Readable.from((async function* () {
    yield bytes.subarray(0, 700);
    await new Promise((done) => setTimeout(done, 20));
    throw new Error('connection lost');
  })());
  await assert.rejects(addPiece(upload, 0, cut));
  const { received } = await uploadState(upload._id, owner);
  assert.equal(received, 700);
  const { file } = await addPiece(upload, received, body(bytes.subarray(received)));
  assert.deepEqual(fs.readFileSync(path.join(root, file.path)), bytes);
});

test('a piece for the wrong place is refused with the right one', async () => {
  const upload = start(2000);
  await addPiece(upload, 0, body(video().subarray(0, 500)));
  await assert.rejects(addPiece(upload, 0, body(Buffer.alloc(10))), (error) => error.code === 'WRONG_OFFSET' && error.details.received === 500);
});

test('more bytes than the file has are refused', async () => {
  const upload = start(100);
  await assert.rejects(addPiece(upload, 0, body(Buffer.alloc(200))), { code: 'PIECE_TOO_BIG' });
});

test('two requests cannot write the same upload at once', async () => {
  const upload = start(2000);
  const slow = new Readable({ read() {} });
  const first = addPiece(upload, 0, slow);
  await assert.rejects(addPiece(upload, 0, body(Buffer.alloc(10))), { code: 'UPLOAD_BUSY' });
  await assert.rejects(first);
});

test('a file that is not a video is refused and removed', async () => {
  const upload = start(50);
  await assert.rejects(addPiece(upload, 0, body(Buffer.from('<html>'.padEnd(50)))), { code: 'BAD_FILE_TYPE' });
  assert.equal(uploads.size, 0);
  assert.equal(await receivedOf(upload._id), 0);
});

test('if the server stopped right before recording the file, asking for the state finishes it', async () => {
  const bytes = video();
  const upload = start(bytes.length);
  fs.mkdirSync(path.join(root, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(root, 'uploads', `${upload._id}.part`), bytes);
  const { file } = await uploadState(upload._id, owner);
  assert.equal(file.size, bytes.length);
});

test('H.265 is recognised', async () => {
  const file = path.join(root, 'x.mp4');
  fs.writeFileSync(file, video('hvc1'));
  assert.deepEqual(await inspectVideo(file), { isVideo: true, hevc: true });
  fs.writeFileSync(file, video());
  assert.deepEqual(await inspectVideo(file), { isVideo: true, hevc: false });
});

test('a play link opens one file for a limited time', () => {
  const now = Date.UTC(2026, 11, 23, 10, 30);
  const link = new URL(watchLink('abc', 'video', now), 'http://x');
  const [until, key] = [link.searchParams.get('until'), link.searchParams.get('key')];
  assert.ok(isWatchLink('abc', until, key, now));
  assert.ok(!isWatchLink('other', until, key, now));
  assert.ok(!isWatchLink('abc', Number(until) + 1, key, now));
  assert.ok(!isWatchLink('abc', until, key, now + 8 * 3600 * 1000));
});

test('a picture is kept as the type its bytes say, and anything else is refused', async () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 3)]);
  const upload = Object.assign(start(jpeg.length), { name: 'cover.png', mime: 'image/png' });
  const { file } = await addPiece(upload, 0, body(jpeg));
  assert.equal(file.mime, 'image/jpeg');
  assert.match(file.path, /\.jpg$/);
  const svg = Buffer.from('<svg onload="x()">'.padEnd(40));
  await assert.rejects(addPiece(Object.assign(start(40), { mime: 'image/png' }), 0, body(svg)), { code: 'BAD_FILE_TYPE' });
});

test('pictures have their own size limit and never go to partner content', async () => {
  const picture = { name: 'a.png', mime: 'image/png', uploadedBy: owner };
  await assert.rejects(openUpload({ ...picture, folder: owner, size: 16 * 1024 * 1024 }), { code: 'FILE_TOO_BIG' });
  await assert.rejects(openUpload({ ...picture, content: owner, size: 10 }), { code: 'BAD_FILE_TYPE' });
});
