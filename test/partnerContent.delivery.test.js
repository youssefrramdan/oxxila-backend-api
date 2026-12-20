import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAY } from '../src/services/partners/shared.js';
import {
  adminExtension,
  autoConfirmTask,
  commitmentOf,
  computeState,
  deadlineFor,
  needsLateNotice,
  needsReminder,
  partnerExtension,
  pauseFields,
  requiredText,
  ruleFor,
} from '../src/services/partners/content/delivery.js';

const T0 = new Date('2026-12-01T10:00:00Z');
const at = (days) => new Date(+T0 + days * DAY);
const base = (over = {}) => ({ anyOf: ['reel'], count: 1, state: 'due', deliverBy: at(14), ...over });
const item = (over = {}) => ({ format: 'reel', status: 'in_review', late: false, review: {}, ...over });
const state = (delivery, items, now, receivedAt = T0) => computeState({ delivery, receivedAt, items, now });

test('rules come from the campaign / batch', () => {
  assert.deepEqual(ruleFor('campaign', { content: { types: ['reel', 'post'], count: 2, deliverDays: 10 } }), { anyOf: ['reel', 'post'], count: 2, deliverDays: 10 });
  assert.deepEqual(ruleFor('batch', { content: { deliverDays: 14 } }, { format: 'stories3' }), { anyOf: ['story'], count: 3, deliverDays: 14 });
  assert.deepEqual(ruleFor('batch', { content: { deliverDays: 14 } }, { format: 'post' }), { anyOf: ['post'], count: 1, deliverDays: 14 });
  assert.deepEqual(ruleFor('batch', { content: { deliverDays: 7 } }, { format: 'reel' }), { anyOf: ['reel'], count: 1, deliverDays: 7 });
  assert.equal(requiredText(['reel'], 1), 'ريل واحد');
  assert.equal(requiredText(['story'], 3), '3 ستوري');
  assert.equal(requiredText(['reel', 'post'], 2), '2 من: ريل / بوست');
});

test('state: waiting for the product, due, late', () => {
  assert.equal(state(base({ state: 'waiting_product', deliverBy: null }), [], at(1), null).state, 'waiting_product');
  assert.equal(state(base(), [], at(5)).state, 'due');
  assert.equal(state(base(), [], at(15)).state, 'late');
});

test('state: in review beats due/late, changes beats in review', () => {
  assert.equal(state(base(), [item({ status: 'in_review' })], at(20)).state, 'in_review');
  assert.equal(state(base(), [item({ status: 'awaiting_partner' })], at(2)).state, 'in_review');
  assert.equal(state(base(), [item({ status: 'in_review' }), item({ status: 'changes' })], at(2)).state, 'changes');
});

test('state: done when enough approved items of the right format; onTime follows the late flags', () => {
  const ok = state(base(), [item({ status: 'approved', review: { at: at(3) } })], at(4));
  assert.equal(ok.state, 'done');
  assert.equal(ok.onTime, true);
  assert.equal(+ok.doneAt, +at(3));
  const lateOne = state(base(), [item({ status: 'approved', late: true, review: { at: at(16) } })], at(17));
  assert.equal(lateOne.state, 'done');
  assert.equal(lateOne.onTime, false); // delivered late, still done
  // 3 stories: two approved is not enough, the wrong format does not count, rejected ones are ignored
  const d = base({ anyOf: ['story'], count: 3 });
  const two = [item({ format: 'story', status: 'approved', review: { at: at(1) } }), item({ format: 'story', status: 'approved', review: { at: at(2) } })];
  assert.equal(state(d, two, at(3)).state, 'due');
  assert.equal(state(d, [...two, item({ format: 'reel', status: 'approved', review: { at: at(3) } })], at(4)).state, 'due');
  assert.equal(state(d, [...two, item({ format: 'story', status: 'rejected' })], at(4)).state, 'due');
  const three = state(d, [...two, item({ format: 'story', status: 'approved', review: { at: at(5) } })], at(6));
  assert.equal(three.state, 'done');
  assert.equal(+three.doneAt, +at(5)); // the time of the last needed approval
  // "any of these types"
  assert.equal(state(base({ anyOf: ['reel', 'post'] }), [item({ format: 'post', status: 'approved', review: { at: at(1) } })], at(2)).state, 'done');
});

test('state: a vanished post that was approved still counts; a re-opened one does not', () => {
  assert.equal(state(base(), [item({ status: 'gone', gone: { prev: 'approved' }, review: { at: at(1) } })], at(2)).state, 'done');
  assert.equal(state(base(), [item({ status: 'gone', gone: { prev: 'in_review' } })], at(2)).state, 'due');
  assert.equal(state(base({ state: 'done' }), [item({ status: 'in_review' })], at(2)).state, 'in_review'); // re-opened
});

test('state: paused / missed / quit / cancelled stay until an action changes them; forced done stays done', () => {
  for (const s of ['paused', 'missed', 'quit', 'cancelled']) {
    assert.equal(state(base({ state: s }), [item({ status: 'approved', review: { at: at(1) } })], at(2)).state, s);
  }
  assert.equal(state(base({ forced: true, state: 'done' }), [], at(30)).state, 'done');
});

test('deadline: receipt + days (+ extension); reminder once, 3 days before; late notice once', () => {
  assert.equal(+deadlineFor(T0, 14, 0), +at(14));
  assert.equal(+deadlineFor(T0, 14, 7), +at(21));
  const d = base();
  assert.equal(needsReminder(d, at(10), 3), false);
  assert.equal(needsReminder(d, at(11), 3), true);
  assert.equal(needsReminder({ ...d, remindedAt: at(11) }, at(12), 3), false); // only once
  assert.equal(needsReminder({ ...d, state: 'in_review' }, at(12), 3), false);
  assert.equal(needsReminder({ ...d, state: 'late' }, at(15), 3), false);
  assert.equal(needsLateNotice({ state: 'late', lateNotifiedAt: null }), true);
  assert.equal(needsLateNotice({ state: 'late', lateNotifiedAt: at(15) }), false);
  assert.equal(needsLateNotice({ state: 'due' }), false);
});

test('extension: the partner once, up to 2 days after the deadline; the team 1-30 days any time', () => {
  const d = base();
  const ext = partnerExtension(d, at(10), 7, 'سفر');
  assert.equal(+ext.deliverBy, +at(21));
  assert.equal(ext.extension.partnerUsed, true);
  assert.equal(ext.extension.days, 7);
  assert.equal(ext.remindedAt, null); // the reminder can fire again for the new date
  assert.throws(() => partnerExtension({ ...d, ...ext }, at(11), 7), (e) => e.code === 'ALREADY_EXTENDED' && e.statusCode === 409);
  // after the deadline: still fine on day 15.9, too late on day 16.1
  assert.doesNotThrow(() => partnerExtension(d, new Date(+at(14) + 1.9 * DAY), 7));
  assert.throws(() => partnerExtension(d, new Date(+at(14) + 2.1 * DAY), 7), (e) => e.code === 'TOO_LATE');
  // the team can add after the partner used theirs, and it stacks
  const afterPartner = { ...d, ...ext };
  const more = adminExtension(afterPartner, at(30), 5, 'ok');
  assert.equal(+more.deliverBy, +at(26));
  assert.equal(more.extension.days, 12);
  assert.equal(more.extension.by, 'admin');
  assert.equal(more.extension.partnerUsed, true);
  assert.throws(() => adminExtension(d, at(1), 0), (e) => e.code === 'BAD_DAYS');
  assert.throws(() => adminExtension(d, at(1), 31), (e) => e.code === 'BAD_DAYS');
  // an admin extension does not use up the partner's one
  assert.equal(adminExtension(d, at(1), 3).extension.partnerUsed, false);
});

test('problem: pause keeps the time left; a resent product starts a fresh deadline after its receipt', () => {
  const d = base();
  const p = pauseFields(d, at(9));
  assert.equal(p.state, 'paused');
  assert.equal(p.deliverBy, null);
  assert.equal(p.pausedLeftMs, 5 * DAY);
  // while paused nothing changes the state, even a deadline in the past
  assert.equal(state({ ...d, ...p }, [], at(40)).state, 'paused');
  // resend: waiting for the new product (no receipt yet) …
  const resent = { ...d, state: 'waiting_product', deliverBy: null, pausedAt: null, pausedLeftMs: null };
  assert.equal(state(resent, [], at(20), null).state, 'waiting_product');
  // … new receipt on day 20: a fresh 14 days from then, not the old leftovers
  const receipt = at(20);
  const fresh = { ...resent, state: 'due', deliverBy: deadlineFor(receipt, 14, 0) };
  assert.equal(+fresh.deliverBy, +at(34));
  assert.equal(state(fresh, [], at(33), receipt).state, 'due');
  assert.equal(state(fresh, [], at(35), receipt).state, 'late');
});

test('commitment: last 6 finished tasks; quit before receipt and cancelled do not count', () => {
  assert.equal(commitmentOf([]), null);
  assert.equal(commitmentOf([{ state: 'due' }, { state: 'cancelled' }, { state: 'quit', quit: { afterReceipt: false } }]), null);
  const done = (n, onTime = true) => ({ state: 'done', onTime, at: at(n) });
  assert.deepEqual(commitmentOf([done(1), done(2, false), { state: 'missed', at: at(3) }, { state: 'quit', quit: { afterReceipt: true }, at: at(4) }]), { done: 1, total: 4, ratio: 0.25 });
  // only the newest 6 count
  const many = [done(1, false), done(2, false), done(3), done(4), done(5), done(6), done(7), done(8)];
  assert.deepEqual(commitmentOf(many), { done: 6, total: 6, ratio: 1 });
  // a late "done" is not a "done on time"
  assert.equal(commitmentOf([done(1, false)]).ratio, 0);
});

test('auto-confirm: after the hours passed, only when exactly one open task fits', () => {
  const content = { status: 'awaiting_partner', match: 'suggested', format: 'reel', createdAt: T0 };
  const reel = (id) => ({ id, anyOf: ['reel'] });
  const post = { id: 'p', anyOf: ['post'] };
  assert.equal(autoConfirmTask(content, [reel('a')], new Date(+T0 + 23 * 3600e3), 24), null); // too early
  assert.equal(autoConfirmTask(content, [reel('a')], new Date(+T0 + 25 * 3600e3), 24)?.id, 'a'); // one task
  assert.equal(autoConfirmTask(content, [reel('a'), reel('b')], new Date(+T0 + 25 * 3600e3), 24), null); // two tasks: stays
  assert.equal(autoConfirmTask(content, [reel('a'), post], new Date(+T0 + 25 * 3600e3), 24)?.id, 'a'); // other formats do not count
  assert.equal(autoConfirmTask(content, [post], new Date(+T0 + 25 * 3600e3), 24), null);
  assert.equal(autoConfirmTask({ ...content, status: 'in_review' }, [reel('a')], new Date(+T0 + 99 * 3600e3), 24), null);
  assert.equal(autoConfirmTask({ ...content, match: 'none' }, [reel('a')], new Date(+T0 + 99 * 3600e3), 24), null);
});
