// PR gifts to several partners at once: the checks run first, then one gift per partner. Models are stubbed (no database).
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import mongoose from 'mongoose';
import Order from '../src/models/Order.js';
import PartnerCampaign from '../src/models/PartnerCampaign.js';
import PartnerGift from '../src/models/PartnerGift.js';
import PrBatch from '../src/models/PrBatch.js';
import PrRequest from '../src/models/PrRequest.js';
import PrStock from '../src/models/PrStock.js';
import Product from '../src/models/Product.js';
import User from '../src/models/User.js';
import { sendGifts } from '../src/controllers/partners/pr.controller.js';
import { syncPrStock } from '../src/utils/prOrders.js';

const id = () => String(new mongoose.Types.ObjectId());
const rows = (value) => ({ select() { return this; }, sort() { return this; }, lean: async () => value });

const P1 = id();
const P2 = id();
const GONE = id();
const PRODUCT = id();
let users;
let gifts;
let store; // units in the store
let held; // units held for partners

beforeEach(() => {
  users = [
    { _id: P1, name: 'Sara', partner: { isPartner: true } },
    { _id: P2, name: 'Omar', partner: { isPartner: true } },
    { _id: GONE, name: 'Old Partner', partner: { isPartner: false } },
  ];
  gifts = [];
  store = 5;
  held = 0;
  User.find = (q) => rows(users.filter((u) => q._id.$in.map(String).includes(String(u._id))));
  User.findById = () => rows(null);
  Product.countDocuments = async (q) => q._id.$in.length;
  // None of these products is a bundle.
  Product.find = (q) => rows(q?.['bundleItems.0'] ? [] : [{ _id: PRODUCT, nameAr: 'منتج', nameEn: 'Product', stock: store }]);
  Product.findById = () => rows({ _id: PRODUCT, stock: store });
  Product.updateOne = async (q, u) => {
    if (q.stock && store < q.stock.$gte) return { modifiedCount: 0 };
    store += u.$inc.stock;
    return { modifiedCount: 1 };
  };
  PrStock.find = () => rows([{ product: PRODUCT, allocated: held }]);
  PrStock.updateOne = async (q, u) => {
    if (u.$inc) {
      if (q.allocated !== held) return { modifiedCount: 0 };
      held += u.$inc.allocated;
    }
    return { modifiedCount: 1 };
  };
  Order.aggregate = async () => [];
  PrBatch.find = () => rows([]);
  PrRequest.find = () => rows([]);
  PartnerCampaign.find = () => rows([]);
  PartnerGift.find = () => rows(gifts.filter((g) => g.status === 'waiting_address'));
  PartnerGift.insertMany = async (docs) => {
    const made = docs.map((doc) => ({ _id: id(), status: 'waiting_address', ...doc, save: async () => {} }));
    gifts.push(...made);
    return made;
  };
  PartnerGift.deleteMany = async (q) => { gifts = gifts.filter((g) => !q._id.$in.includes(g._id)); };
});

const items = [{ product: PRODUCT, qty: 2 }];

test('a gift to two partners makes two gifts and holds qty x 2 from the store', async () => {
  const sent = await sendGifts({ partnerIds: [P1, P2, P1], items, message: 'hi' }); // the repeated partner counts once
  assert.equal(sent.length, 2);
  assert.deepEqual(gifts.map((g) => String(g.partner)).sort(), [P1, P2].sort());
  assert.ok(gifts.every((g) => g.items.length === 1 && g.items[0].qty === 2 && g.message === 'hi'));
  assert.deepEqual([store, held], [1, 4]);
  // The gifts are cancelled: everything goes back to the store by itself.
  gifts = [];
  await syncPrStock([PRODUCT]);
  assert.deepEqual([store, held], [5, 0]);
});

test('not enough stock for every partner: 409 and no gift at all', async () => {
  store = 3; // enough for one partner (2), not for two (4)
  await assert.rejects(sendGifts({ partnerIds: [P1, P2], items }), (e) => {
    assert.equal(e.statusCode, 409);
    assert.equal(e.code ?? e.details?.code, 'PR_STOCK_SHORT');
    return true;
  });
  assert.equal(gifts.length, 0);
  assert.deepEqual([store, held], [3, 0]);
});

test('a customer buys between the check and the hold: the gifts are undone', async () => {
  const insert = PartnerGift.insertMany;
  PartnerGift.insertMany = async (docs) => {
    store = 1;
    return insert(docs);
  };
  await assert.rejects(sendGifts({ partnerIds: [P1, P2], items }), (e) => (e.code ?? e.details?.code) === 'PR_STOCK_SHORT');
  assert.equal(gifts.length, 0);
  assert.deepEqual([store, held], [1, 0]);
});

test('a partner who is not active: 409 with their name, and no gift at all', async () => {
  await assert.rejects(sendGifts({ partnerIds: [P1, GONE], items }), (e) => {
    assert.equal(e.statusCode, 409);
    assert.equal(e.code ?? e.details?.code, 'PARTNER_NOT_ACTIVE');
    assert.deepEqual(e.details?.details?.names ?? e.details?.names, ['Old Partner']);
    return true;
  });
  assert.equal(gifts.length, 0);
  await assert.rejects(sendGifts({ partnerIds: [P1, id()], items }), (e) => e.statusCode === 409); // unknown id
  assert.equal(gifts.length, 0);
});
