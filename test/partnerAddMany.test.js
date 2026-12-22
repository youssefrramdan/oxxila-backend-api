// Adding many partners at once (who is skipped) and the partner list groups. Pure rules, no database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skipReason } from '../src/controllers/partners/applications.controller.js';
import { countSegments, inSegment, segmentsOf } from '../src/services/partners/segments.js';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-06-30T12:00:00Z');
const ago = (days) => new Date(+now - days * DAY);

test('add-many skips partners, admins, deactivated and missing accounts', () => {
  assert.equal(skipReason(null), 'NOT_FOUND');
  assert.equal(skipReason({ role: 'user', active: true, partner: { isPartner: true } }), 'ALREADY_PARTNER');
  assert.equal(skipReason({ role: 'admin', active: true }), 'ADMIN_ACCOUNT');
  assert.equal(skipReason({ role: 'user', active: false }), 'INACTIVE');
  assert.equal(skipReason({ role: 'user', active: true }), null);
  assert.equal(skipReason({ role: 'user' }), null); // active defaults to true
});

test('a sale in the last 30 days means selling, otherwise sleeping', () => {
  assert.equal(segmentsOf({ active: true, lastSaleAt: ago(3), now }).selling, true);
  assert.equal(segmentsOf({ active: true, lastSaleAt: ago(30), now }).selling, true);
  const quiet = segmentsOf({ active: true, lastSaleAt: ago(31), now });
  assert.deepEqual([quiet.selling, quiet.sleeping], [false, true]);
  assert.equal(segmentsOf({ active: true, lastSaleAt: null, now }).sleeping, true);
});

test('follow-up reasons come from a late payout and late content, and can sit with selling', () => {
  const s = segmentsOf({ active: true, lastSaleAt: ago(1), lateWithdrawal: true, lateContent: true, now });
  assert.deepEqual(s.reasons, ['withdrawal', 'lateContent']);
  assert.ok(s.followUp && s.selling);
  assert.equal(segmentsOf({ active: true, lateContent: true, now }).followUp, true);
  assert.equal(segmentsOf({ active: true, now }).followUp, false);
});

test('a stopped partner is only in "suspended"; counts: all means active partners', () => {
  const stopped = segmentsOf({ active: false, lastSaleAt: ago(1), lateWithdrawal: true, now });
  assert.ok(stopped.suspended && !stopped.selling && !stopped.sleeping && !stopped.followUp);
  assert.ok(inSegment(stopped, 'suspended') && !inSegment(stopped, 'selling') && inSegment(stopped, 'all'));
  const counts = countSegments([
    segmentsOf({ active: true, lastSaleAt: ago(2), now }),
    segmentsOf({ active: true, lateContent: true, now }),
    stopped,
  ]);
  assert.deepEqual(counts, { all: 2, selling: 1, followUp: 1, sleeping: 1, suspended: 1 });
});
