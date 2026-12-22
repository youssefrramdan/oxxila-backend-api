import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanSource, orderSource } from '../src/constants/shareSources.js';
import { cairoDay, mergeSources } from '../src/services/partners/sources.js';

test('an order keeps the source only when the link had the code it used', () => {
  assert.equal(orderSource({ code: 'oxxx22', via: 'ig' }, 'OXXX22'), 'ig');
  assert.equal(orderSource({ code: 'OTHER1', via: 'ig' }, 'OXXX22'), null);
  assert.equal(orderSource({ code: 'OXXX22', via: 'ig' }, null), null);
  assert.equal(orderSource(undefined, 'OXXX22'), null);
  assert.equal(orderSource({ code: 'OXXX22', via: '<b>' }, 'OXXX22'), null);
  assert.equal(cleanSource({ $gt: '' }), null);
});

test('orders without a source count as direct, the busiest place comes first', () => {
  const rows = mergeSources([{ _id: 'ig', n: 40 }, { _id: 'direct', n: 3 }, { _id: 'fb', n: 9 }], [{ _id: 'ig', n: 5 }, { _id: null, n: 6 }]);
  assert.deepEqual(rows, [{ via: 'direct', visits: 3, orders: 6 }, { via: 'ig', visits: 40, orders: 5 }, { via: 'fb', visits: 9, orders: 0 }]);
});

test('a visit counts on its Cairo day', () => {
  assert.equal(cairoDay(new Date('2026-12-21T23:30:00Z')), '2026-12-22');
});
