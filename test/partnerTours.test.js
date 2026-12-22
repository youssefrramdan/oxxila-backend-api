import assert from 'node:assert/strict';
import test from 'node:test';
import { PARTNER_TOURS, toursUpdate } from '../src/constants/partnerTours.js';
import User from '../src/models/User.js';

test('a finished tour is added once and unknown ids are left out', () => {
  assert.deepEqual(toursUpdate({ tours: ['main', 'nope'] }), { $addToSet: { 'partner.toursSeen': { $each: ['main'] } } });
});

test('reset empties the list, so every tour shows again', () => {
  assert.deepEqual(toursUpdate({ reset: true, tours: ['main'] }), { $set: { 'partner.toursSeen': [] } });
});

test('a new partner has seen nothing, and the ids do not repeat', () => {
  assert.equal(new User({ partner: { isPartner: true } }).partner.toursSeen.length, 0);
  assert.equal(new Set(PARTNER_TOURS).size, PARTNER_TOURS.length);
});
