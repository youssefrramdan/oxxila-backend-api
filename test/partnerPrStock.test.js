// How many units move between the store and the partners' held stock. Pure rule, no database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stockByUse, stockMove } from '../src/utils/prOrders.js';

test('opening a campaign for 15 partners takes 15 units from the store', () => {
  assert.deepEqual(stockMove({ sent: 0, reserved: 15, allocated: 0, stock: 80 }), { move: 15, short: 0 });
});

test('choosing 12 of 15 gives 3 back; a cancelled campaign gives everything back', () => {
  assert.deepEqual(stockMove({ sent: 12, reserved: 0, allocated: 15, stock: 65 }), { move: -3, short: 0 });
  assert.deepEqual(stockMove({ sent: 0, reserved: 0, allocated: 15, stock: 65 }), { move: -15, short: 0 });
});

test('a promise turning into an order moves nothing', () => {
  assert.deepEqual(stockMove({ sent: 5, reserved: 10, allocated: 15, stock: 0 }), { move: 0, short: 0 });
});

test('a short store gives what it has and says what is missing', () => {
  assert.deepEqual(stockMove({ sent: 0, reserved: 15, allocated: 5, stock: 4 }), { move: 4, short: 6 });
  assert.deepEqual(stockMove({ sent: 0, reserved: 3, allocated: 0, stock: 0 }), { move: 0, short: 3 });
});

test('units are grouped by the campaign or gift they went to, the ones still holding units first', () => {
  const use = (kind, ref, reserved, sent) => ({ kind, ref, reserved, sent, qty: reserved + sent });
  const numbers = new Map([
    ['cream', { usedBy: [use('gift', 'g1', 0, 1), use('campaign', 'c1', 7, 3)] }],
    ['serum', { usedBy: [use('campaign', 'c1', 10, 0)] }],
  ]);
  assert.deepEqual(stockByUse(numbers), [
    { kind: 'campaign', ref: 'c1', held: 17, sent: 3, lines: [{ product: 'cream', held: 7, sent: 3 }, { product: 'serum', held: 10, sent: 0 }] },
    { kind: 'gift', ref: 'g1', held: 0, sent: 1, lines: [{ product: 'cream', held: 0, sent: 1 }] },
  ]);
});
