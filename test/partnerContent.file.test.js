import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CAN_TAKE_FILE, accountKey, mustSendFile, readNoFile } from '../src/services/partners/content/content.js';
import { authorOf, mapFbMention } from '../src/services/partners/content/metaFacebook.js';
import { wantsFile } from '../src/services/partners/content/metaFiles.js';
import { pageId } from '../src/services/partners/content/metaClient.js';

const code = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.code;
  }
  return null;
};

test('who must send the file: every story and the video of a task', () => {
  const task = { kind: 'campaign' };
  assert.equal(mustSendFile('story', null), true);
  assert.equal(mustSendFile('story', task), true);
  assert.equal(mustSendFile('reel', task), true);
  assert.equal(mustSendFile('reel', null), false);
  assert.equal(mustSendFile('post', task), false);
});

test('«the file is not with me» needs a known reason, and a note when it is another one', () => {
  assert.equal(readNoFile(undefined), null);
  assert.equal(readNoFile(''), null);
  assert.equal(readNoFile('deleted').reason, 'deleted');
  assert.equal(readNoFile('other', '  الموبايل ضاع ').note, 'الموبايل ضاع');
  assert.equal(code(() => readNoFile('other', ' ')), 'NOTE_REQUIRED');
  assert.equal(code(() => readNoFile('because')), 'BAD_REQUEST');
});

test('Facebook: the author is the first number of the post id', () => {
  assert.equal(authorOf({ id: '2194749961915293_111' }), '2194749961915293');
  assert.equal(authorOf({ id: '2194749961915293_222' }), '2194749961915293');
  assert.equal(authorOf({ id: '1_2', from: { id: 'real' } }), 'real');
  assert.equal(authorOf({ id: `${pageId()}_5` }), null); // our own page is nobody's account
  assert.equal(authorOf({ id: '12345' }), null);
  assert.equal(mapFbMention({ id: '77_88', permalink_url: 'https://www.facebook.com/77/posts/88' }).authorHandle, '77');
  assert.equal(accountKey('facebook', ' 77 '), '77');
  assert.equal(accountKey('instagram', '@Sara.M'), 'sara.m');
});

test('a post of nobody we know keeps its file only when the team asks', () => {
  const post = { partner: null, status: 'owner_unknown', file: { state: 'none' } };
  assert.equal(wantsFile(post), false);
  assert.equal(wantsFile(post, { unowned: true }), true);
  assert.equal(wantsFile({ ...post, file: { state: 'saved' } }, { unowned: true }), false);
  assert.equal(wantsFile({ ...post, status: 'rejected' }, { unowned: true }), false);
  assert.equal(wantsFile({ ...post, partner: 'p', status: 'in_review' }), true);
  assert.ok(CAN_TAKE_FILE.includes('owner_unknown'));
});
