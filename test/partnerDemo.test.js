// The sample data of src/scripts/partnerDemo.js: its numbers, whatever the day it is loaded. No database.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CAMPAIGNS, CHALLENGES } from '../src/constants/partnerDemoContent.js';
import PartnerCampaign from '../src/models/PartnerCampaign.js';
import PartnerChallenge from '../src/models/PartnerChallenge.js';
import { MONTHS, buildOrders, buildVisits } from '../src/scripts/partnerDemo.js';
import { monthOf } from '../src/services/partners/levels.js';

const partnerId = '6a12c84026629091e478e3e1';
const prices = [310, 255, 300, 190, 300];
const DAYS = ['2026-12-22T13:00:00Z', '2026-12-31T21:30:00Z', '2027-01-01T06:00:00Z', '2027-01-02T00:30:00Z', '2027-02-14T09:00:00Z'].map((d) => new Date(d));

test('six growing months that end on the promised numbers, on any day', () => {
  for (const now of DAYS) {
    const rows = buildOrders({ partnerId, prices, now });
    const start = monthOf(now).start;
    const done = (from, to) => rows.filter((r) => r.status === 'available' && r.availableAt >= from && r.availableAt < to).reduce((n, r) => n + r.base, 0);
    assert.equal(done(start, monthOf(now).end), MONTHS.at(-1).sales, `this month on ${now.toISOString()}`);
    let month = monthOf(new Date(+start - 1));
    for (const m of MONTHS.slice(0, -1).reverse()) {
      assert.equal(done(month.start, month.end), m.sales);
      month = monthOf(new Date(+month.start - 1));
    }
    assert.equal(rows.filter((r) => r.createdAt >= start).length, 38);
  }
});

test('every row is marked as sample, has its own order id, and nothing is in the future', () => {
  for (const now of DAYS) {
    const rows = buildOrders({ partnerId, prices, now });
    assert.equal(new Set(rows.map((r) => String(r.order))).size, rows.length);
    for (const r of rows) {
      assert.equal(String(r.demo.order), String(r.order));
      assert.ok(r.createdAt <= now && (!r.availableAt || (r.availableAt <= now && r.availableAt >= r.createdAt)), `${r.createdAt.toISOString()} ${r.availableAt?.toISOString()} on ${now.toISOString()}`);
      assert.ok(r.base > 0 && Number.isInteger(r.base) && Number.isInteger(r.amount));
    }
    assert.ok(buildVisits({ partnerId, now }).every((v) => v.demo && v.count > 0));
  }
});

test('the campaigns and challenges fit what the dashboard can store', () => {
  for (const c of Object.values(CAMPAIGNS)) {
    const { sampleOnly: _s, reward, boost, ...rest } = c;
    const doc = new PartnerCampaign({ ...rest, reward: { cash: reward.cash, bundle: [] }, ...(boost ? { boost: { ...boost, products: [] } } : {}) });
    assert.equal(doc.validateSync(), undefined);
  }
  for (const c of Object.values(CHALLENGES)) assert.equal(new PartnerChallenge(c).validateSync(), undefined);
});
