// Finding an order placed without an account, by the short number on it and its phone.
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { findGuestOrderByNumber } from '../src/controllers/order.controller.js';
import Order from '../src/models/Order.js';
import { photoPreload } from '../src/services/seo/html.js';

const ID = '665f1c2ab3d4e5f60711a2b3';
let filter;
const orders = (list) =>
  mock.method(Order, 'find', (query) => {
    filter = query;
    const chain = { select: () => chain, sort: () => chain, limit: () => chain, lean: async () => list };
    return chain;
  });
afterEach(() => mock.restoreAll());

test('matches the shown number in any spelling, only among guest orders of that phone', async () => {
  orders([{ _id: ID }]);
  for (const number of ['OX-1A2B3', 'ox-1a2b3', '1a2b3', ' #OX 1A2B3 ', ID]) {
    assert.equal((await findGuestOrderByNumber(number, '+20 100 000 0000'))?._id, ID, number);
  }
  assert.deepEqual(filter, { 'shippingAddress.phone': '01000000000', user: null, guest: { $ne: null } });
});

test('a wrong, short or odd number and a missing phone find nothing', async () => {
  const find = orders([{ _id: ID }]);
  assert.equal(await findGuestOrderByNumber('OX-FFFFF', '01000000000'), null);
  const calls = find.mock.callCount();
  for (const [number, phone] of [['2b3', '01000000000'], ['.*', '01000000000'], [{ $ne: 1 }, '01000000000'], ['1a2b3', ''], [undefined, undefined]]) {
    assert.equal(await findGuestOrderByNumber(number, phone), null);
  }
  assert.equal(find.mock.callCount(), calls);
});

test('the product photo is preloaded only where it can be resized', () => {
  const tag = photoPreload('https://res.cloudinary.com/x/image/upload/v1/a.png');
  assert.match(tag, /imagesrcset="https:\/\/res\.cloudinary\.com\/x\/image\/upload\/f_auto,q_auto,w_480\/v1\/a\.png 480w, /);
  for (const other of ['', null, 'https://res.cloudinary.com/x/image/upload/w_300,c_fill/a.png', 'https://res.cloudinary.com/x/image/upload/a.svg', 'https://example.com/a.png']) assert.equal(photoPreload(other), '');
});
