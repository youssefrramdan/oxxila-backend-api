import assert from 'node:assert/strict';
import test from 'node:test';
import { duePrizes, stepOf } from '../src/services/partners/prizes.js';

const L = (...targets) => targets.map((target) => ({ target, rewardType: 'cash', value: target * 10 }));
const A = (level, target, status = 'confirmed') => ({ level, target, status });
const targets = (levels, live, awards) => duePrizes(levels, live, awards).map((d) => levels[d.index].target);

test('every reached step pays once', () => {
  assert.deepEqual(targets(L(5, 10, 20), 12, []), [5, 10]);
  assert.deepEqual(targets(L(5, 10, 20), 12, [A(0, 5), A(1, 10, 'pending')]), []);
  assert.deepEqual(targets(L(5, 10), 4, []), []);
});

test('a smaller step added mid-round pays itself, not the old prize again', () => {
  const due = duePrizes(L(5, 10), 10, [A(0, 10)]);
  assert.deepEqual(due, [{ index: 0, slot: 2, revive: null }]);
  assert.deepEqual(duePrizes(L(5, 10), 10, [A(0, 10), A(2, 5)]), []);
});

test('raising a goal someone already won pays nothing more', () => {
  assert.deepEqual(targets(L(12), 15, [A(0, 10)]), []);
  assert.deepEqual(targets(L(12, 20), 20, [A(0, 10)]), [20]);
});

test('a cancelled prize comes back in its own row', () => {
  const gone = A(0, 10, 'cancelled');
  assert.deepEqual(duePrizes(L(10), 10, [gone]), [{ index: 0, slot: 0, revive: gone }]);
  assert.deepEqual(duePrizes(L(5, 10), 7, [gone]), [{ index: 0, slot: 2, revive: null }]);
});

test('two new steps never share a slot', () => {
  const slots = duePrizes(L(2, 4, 10), 10, [A(0, 10), A(1, 7, 'cancelled')]).map((d) => d.slot);
  assert.equal(new Set(slots).size, 2);
  assert.ok(slots.every((s) => s > 1));
});

test('a prize shows its place on the ladder of today', () => {
  assert.equal(stepOf(L(5, 10), A(0, 10)), 1);
  assert.equal(stepOf(L(5), A(3, 10)), 3);
});
