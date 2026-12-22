// How many units move between the store and the partners' held stock. Pure rule, no database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stockMove } from '../src/utils/prOrders.js';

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
