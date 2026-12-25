// Net profit and ROI of the partner report (services/partners/profit.js), and its Excel. No database.
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPartnersWorkbook } from '../src/services/partners/excel.js';
import { addUp, boostExtra, keptLines, profitOf, qualityOf, settle, shippingOf, withPaidShare } from '../src/services/partners/profit.js';

const item = (n, product, price, quantity, bundle) => ({ _id: `i${n}`, product, price, quantity, bundle });
const order = { subtotal: 1000, discountAmount: 100, items: [item(1, 'a', 200, 3), item(2, 'b', 400, 1)] };
const costs = new Map([['a', 80], ['b', 150]]);
const sale = (lines, more = {}) => ({ sales: 900, commission: 180, shipping: 0, lines, ...more });
const none = () => addUp([]);

test('lines carry the discount, lose what came back and use the cost kept on the order', () => {
  const lines = keptLines(order, { returned: [{ orderItemId: 'i1', quantity: 1 }], snapshot: [{ item: 'i1', unitCost: 70 }, { item: 'i2', unitCost: null }], costs });
  assert.deepEqual(lines.map((l) => [l.product, l.quantity, l.net, l.unitCost, l.estimated]), [['a', 2, 360, 70, false], ['b', 1, 360, 150, true]]);
  assert.equal(lines[0].share + lines[1].share, 1);
  assert.equal(keptLines(order, { returned: [{ orderItemId: 'i2', quantity: 1 }], costs }).length, 1);
});

test('a bundle costs its parts, and has no cost when one part has none', () => {
  const one = (bundle) => keptLines({ subtotal: 300, items: [item(1, 'box', 300, 1, bundle)] }, { costs })[0].unitCost;
  assert.equal(one([{ product: 'a', quantity: 2 }, { product: 'b', quantity: 1 }]), 310);
  assert.equal(one([{ product: 'a', quantity: 2 }, { product: 'zzz', quantity: 1 }]), null);
});

test('shipping: only what the buyer did not pay for', () => {
  assert.equal(shippingOf({ shippingPrice: 50 }, 60), 0);
  assert.equal(shippingOf({ shippingPrice: 0 }, 60), 60);
  assert.equal(shippingOf({ shippingPrice: 0 }, undefined), null);
});

test('net profit takes off goods, commission, rewards, free products and shipping', () => {
  const sold = addUp([sale(keptLines(order, { costs }), { shipping: 60 })]);
  const gifts = addUp([{ sales: 0, commission: 0, shipping: 40, lines: keptLines({ subtotal: 0, items: [item(9, 'a', 0, 1)] }, { costs }) }]);
  const p = profitOf({ sold, gifts, money: { commission: 180, rewards: 50 } });
  assert.equal(p.goods, 390); // 3 × 80 + 150
  assert.equal(p.free, 120);
  assert.equal(p.net, 900 - 390 - 60 - 180 - 50 - 120);
  assert.equal(p.roi, Math.round((p.net / 350) * 1000) / 10);
});

test('a missing cost makes the result incomplete, not zero and not a bigger profit', () => {
  const sold = addUp([sale(keptLines(order, { costs: new Map([['a', 80]]) }))]);
  const p = profitOf({ sold, gifts: none(), money: { commission: 180, rewards: 0 } });
  assert.deepEqual([p.complete, p.net, p.roi, [...sold.missing.products]], [false, null, null, ['b']]);
  assert.deepEqual(p.partial, { goods: true, shipping: false, free: false });
  assert.equal(profitOf({ sold: none(), gifts: addUp([{ sales: 0, commission: 0, shipping: null, lines: [] }]), money: { commission: 0, rewards: 0 } }).net, null);
});

test('nobody paid: a profit and no ROI', () => {
  assert.deepEqual(settle({ contribution: 100, paid: 0, complete: true }), { net: 100, paid: 0, roi: null });
  assert.equal(settle({ contribution: 100, paid: 200, complete: true }).roi, -50);
});

test('only the campaign products of an order count', () => {
  const s = addUp([sale(keptLines(order, { costs }), { shipping: 60 })], new Set(['b']));
  assert.deepEqual([s.orders, s.sales, s.goods, s.commission, s.shipping], [1, 360, 150, 72, 24]);
  assert.equal(addUp([sale(keptLines(order, { costs }))], new Set(['x'])).orders, 0);
});

test('a boost costs its extra commission, and gives it back with the goods', () => {
  const row = { rate: 20, lines: [{ product: 'a', base: 540, rate: 30, campaign: 'c' }, { product: 'b', base: 360, rate: 20, campaign: null }] };
  const full = keptLines(order, { costs });
  assert.equal(boostExtra(row, { lines: full }, 'c'), 54);
  assert.equal(boostExtra(row, { lines: keptLines(order, { costs, returned: [{ orderItemId: 'i1', quantity: 1 }] }) }, 'c'), 36);
  assert.equal(boostExtra(row, { lines: full }, 'other'), 0);
  // 162 of the 234 commission is product a's: 108 as usual + 54 extra.
  assert.equal(addUp([sale(withPaidShare(full, row), { commission: 234 })], new Set(['a'])).commission, 162);
});

test('content quality: stars of the rated posts, interactions of those with views', () => {
  const q = qualityOf([{ rating: { stars: 5 }, stats: { views: 1000, likes: 80, comments: 20 } }, { rating: { stars: 4 }, stats: { likes: 900 } }, { stats: {} }]);
  assert.deepEqual(q, { posts: 3, rated: 2, stars: 4.5, views: 1000, engagement: 10 });
  assert.equal(qualityOf([{ stats: {} }]).engagement, null);
});

test('Excel: the profit sheet says «غير مكتمل», and is left out for those who may not see costs', async () => {
  const profit = { sales: 900, goods: 240, shipping: 0, commission: 180, rewards: 0, free: 0, complete: false, partial: { goods: true, shipping: false, free: false }, net: null, paid: 180, roi: null };
  const report = {
    period: { start: '2026-12-01', end: '2026-12-31' }, store: { sales: 900 }, totals: { partners: 1 }, orders: [], challenges: [], withdrawals: [],
    ranking: [{ name: 'منى', sales: 900, profit, visits: { visitors: 10, conversion: 20 }, quality: null }],
    campaigns: [{ titleAr: 'حملة', kind: 'boost', partners: 1, posts: 0, orders: 2, sales: 500, cash: 50, free: 0, complete: true, net: 100, roi: 200 }],
    profit: { ...profit, missing: { products: [{ nameAr: 'سيروم' }], shipping: 0 } },
  };
  const wb = await buildPartnersWorkbook(report);
  const ws = wb.getWorksheet('صافي الربح');
  assert.deepEqual([ws.getCell('A4').value, ws.getCell('C4').value, ws.getCell('H4').value], ['منى', 'غير مكتمل', 'غير مكتمل']);
  assert.match(ws.getCell('A2').value, /سيروم/);
  assert.equal(wb.getWorksheet('الحملات').getCell('J4').value, 200);
  const { profit: _p, ...plain } = report;
  const without = await buildPartnersWorkbook({ ...plain, campaigns: [{ titleAr: 'حملة', kind: 'boost', sales: 5 }] });
  assert.equal(without.getWorksheet('صافي الربح'), undefined);
  assert.equal(without.getWorksheet('الحملات').getCell('H3').value, null);
});
