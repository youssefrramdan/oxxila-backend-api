import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bundlePrices, setsAvailable, stockMoves } from '../src/utils/bundles.js';

const parts = new Map([
  ['a', { price: 300, stock: 7, isActive: true }],
  ['b', { price: 190, stock: 10, isActive: true }],
  ['off', { price: 10, stock: 99, isActive: false }],
]);

test('a bundle is as available as its scarcest part', () => {
  assert.equal(setsAvailable([{ product: 'a', quantity: 2 }, { product: 'b', quantity: 1 }], parts), 3);
  assert.equal(setsAvailable([{ product: 'a', quantity: 1 }, { product: 'off', quantity: 1 }], parts), 0);
  assert.equal(setsAvailable([{ product: 'a', quantity: 1 }, { product: 'gone', quantity: 1 }], parts), 0);
});

test('price: typed by hand, or a percentage off the parts', () => {
  const bundleItems = [{ product: 'a', quantity: 1 }, { product: 'b', quantity: 2 }];
  assert.deepEqual(bundlePrices({ bundleItems, bundlePercent: null }, parts), { bundleValue: 680 });
  assert.deepEqual(bundlePrices({ bundleItems, bundlePercent: 15 }, parts), { bundleValue: 680, price: 578 });
});

test('a bundle line moves its parts, together with the same product bought alone', () => {
  const moves = stockMoves([
    { product: 'set', quantity: 2, bundle: [{ product: 'a', quantity: 1 }, { product: 'b', quantity: 3 }] },
    { product: 'a', quantity: 1 },
  ]);
  assert.deepEqual(moves, [
    { product: 'set', stock: 0, sold: 2 },
    { product: 'a', stock: 3, sold: 1 },
    { product: 'b', stock: 6, sold: 0 },
  ]);
});
