import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { adClientOf, customData, purchaseEventId, userData } from '../src/services/metaCapi.js';

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

test('personal details are sent hashed, the phone with its country code', () => {
  const data = userData(
    { ip: '1.2.3.4', ua: 'UA', fbp: 'fb.1.1.2' },
    { email: ' Mona@Example.com ', phone: '+20 101 234 5678', name: 'Mona Ali Hassan', userId: 'u1' },
  );
  assert.equal(data.em, sha('mona@example.com'));
  assert.equal(data.ph, sha('201012345678'));
  assert.equal(data.fn, sha('mona'));
  assert.equal(data.ln, sha('ali hassan'));
  assert.equal(data.external_id, sha('u1'));
  assert.equal(data.client_ip_address, '1.2.3.4');
  assert.equal(JSON.stringify(data).toLowerCase().includes('mona'), false);
});

test('missing details are left out, not hashed as empty', () => {
  assert.deepEqual(userData({ ip: '1.1.1.1', ua: 'UA' }, { email: null, phone: '', name: '' }), {
    client_ip_address: '1.1.1.1',
    client_user_agent: 'UA',
  });
});

test('content ids and amounts follow the order, in EGP', () => {
  const lines = [{ product: 'a', quantity: 2, price: 100 }, { product: 'b', quantity: 1, price: 50 }];
  const data = customData(lines, 285, (id) => (id === 'b' ? 'SKU-B' : id), 'o1');
  assert.deepEqual(data.content_ids, ['a', 'SKU-B']);
  assert.deepEqual(data.contents[0], { id: 'a', quantity: 2, item_price: 100 });
  assert.equal(data.value, 285);
  assert.equal(data.currency, 'EGP');
  assert.equal(data.num_items, 3);
  assert.equal(data.order_id, 'o1');
  assert.equal(purchaseEventId('o1'), 'purchase.o1');
});

test('browser ids that are not Meta ids are dropped', () => {
  const req = { ip: '1.1.1.1', get: () => 'UA', body: { ad: { fbp: 'fb.1.1700000000.123', fbc: { $ne: 1 } } } };
  assert.deepEqual(adClientOf(req), { fbp: 'fb.1.1700000000.123', fbc: undefined, ip: '1.1.1.1', ua: 'UA' });
});
