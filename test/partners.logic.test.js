// Pure partner-program rules: the Cairo period windows, the commission rate, the level, the ranking order.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byRank, rankRound } from '../src/services/partners/challenges.js';
import { nearCounts, tierForSales, tierIndex } from '../src/services/partners/levels.js';
import { baseRateFor, cairoParts, commissionBase, maskName, periodWindow, planRate, tierFor } from '../src/services/partners/program.js';

const iso = (d) => d.toISOString();

test('a day runs from Cairo midnight to the next one', () => {
  const late = periodWindow({ period: 'day' }, new Date('2026-12-20T21:30:00Z')); // 23:30 in Cairo
  assert.equal(late.key, '2026-12-20');
  assert.equal(iso(late.start), '2026-12-19T22:00:00.000Z');
  assert.equal(iso(late.end), '2026-12-20T22:00:00.000Z');
  const after = periodWindow({ period: 'day' }, new Date('2026-12-20T22:30:00Z')); // 00:30 next day in Cairo
  assert.equal(after.key, '2026-12-21');
});

test('a week is Saturday to Friday', () => {
  for (const at of ['2026-12-19T10:00:00Z', '2026-12-20T10:00:00Z', '2026-12-25T21:59:00Z']) {
    const w = periodWindow({ period: 'week' }, new Date(at));
    assert.equal(w.key, 'W2026-12-19', at);
    assert.equal(iso(w.start), '2026-12-18T22:00:00.000Z');
    assert.equal(iso(w.end), '2026-12-25T22:00:00.000Z');
  }
  assert.equal(periodWindow({ period: 'week' }, new Date('2026-12-25T22:00:00Z')).key, 'W2026-12-26');
});

test('a month starts at Cairo midnight on the 1st, summer time included', () => {
  const dec = periodWindow({ period: 'month' }, new Date('2026-12-31T21:59:00Z'));
  assert.equal(dec.key, '2026-12');
  assert.equal(iso(dec.start), '2026-11-30T22:00:00.000Z');
  assert.equal(iso(dec.end), '2026-12-31T22:00:00.000Z');
  const jul = periodWindow({ period: 'month' }, new Date('2026-07-15T12:00:00Z'));
  assert.equal(jul.key, '2026-07');
  assert.deepEqual(cairoParts(jul.start), { y: 2026, m: 7, d: 1, h: 0, mi: 0, s: 0 });
  assert.deepEqual(cairoParts(jul.end), { y: 2026, m: 8, d: 1, h: 0, mi: 0, s: 0 });
});

test('a date range needs both ends', () => {
  assert.equal(periodWindow({ period: 'range', startsAt: '2026-12-01' }), null);
  const r = periodWindow({ period: 'range', startsAt: '2026-12-01T00:00:00Z', endsAt: '2026-12-10T00:00:00Z' });
  assert.equal(r.key, 'range');
  assert.equal(iso(r.end), '2026-12-10T00:00:00.000Z');
});

const tiers = [
  { key: 'basic', minMonthlySales: 0, commissionRate: 20 },
  { key: 'silver', minMonthlySales: 5000, commissionRate: 22 },
  { key: 'gold', minMonthlySales: 15000, commissionRate: 25 },
];

test('commission rate: with levels on, the higher of the level and the own rate', () => {
  const on = { partnersHub: { tiersEnabled: true }, partnerTiers: tiers, partnerCommissionRate: 15 };
  assert.equal(baseRateFor({ partner: { tier: 'silver' } }, on), 22);
  assert.equal(baseRateFor({ partner: { tier: 'silver', commissionRate: 30 } }, on), 30);
  assert.equal(baseRateFor({ partner: { tier: 'gold', commissionRate: 21 } }, on), 25);
  assert.equal(baseRateFor({ partner: {} }, on), 20, 'no level means basic');
  assert.equal(tierFor({ partner: { tier: 'gone' } }, on), null);
});

test('commission rate: with levels off, the own rate, then the program rate, then 20', () => {
  const off = { partnersHub: { tiersEnabled: false }, partnerTiers: tiers, partnerCommissionRate: 15 };
  assert.equal(baseRateFor({ partner: { tier: 'gold', commissionRate: 12 } }, off), 12);
  assert.equal(baseRateFor({ partner: { tier: 'gold' } }, off), 15);
  assert.equal(baseRateFor({ partner: {} }, { partnersHub: {} }), 20);
});

test('commission rate plans: level, extra over the level, fixed', () => {
  const on = { partnersHub: { tiersEnabled: true }, partnerTiers: tiers, partnerCommissionRate: 15 };
  const off = { ...on, partnersHub: { tiersEnabled: false } };
  const ladder = (partner) => tiers.map((t) => baseRateFor({ partner: { ...partner, tier: t.key } }, on));
  assert.deepEqual(ladder({ rateMode: 'level', commissionRate: 40 }), [20, 22, 25], 'an old number is ignored');
  assert.deepEqual(ladder({ rateMode: 'bonus', rateBonus: 3 }), [23, 25, 28], 'the extra stays on every level');
  assert.deepEqual(ladder({ rateMode: 'fixed', commissionRate: 21 }), [21, 21, 21], 'fixed even below the level');
  assert.equal(baseRateFor({ partner: { rateMode: 'bonus', rateBonus: 3 } }, off), 18);
  assert.equal(baseRateFor({ partner: { rateMode: 'level' } }, off), 15);
  assert.equal(planRate({ rateMode: 'fixed', commissionRate: 0 }, 25), 0);
  assert.equal(planRate({ rateMode: 'bonus', rateBonus: 90 }, 25), 100, 'never over 100');
  assert.equal(planRate({ rateMode: 'bonus', rateBonus: 0.1 }, 20.2), 20.3);
});

test('commission is paid on the subtotal after the discount, never below zero', () => {
  assert.equal(commissionBase({ subtotal: 1000, discountAmount: 100 }), 900);
  assert.equal(commissionBase({ subtotal: 50, discountAmount: 80 }), 0);
  assert.equal(commissionBase({ subtotal: 99.999 }), 100);
});

test('level: the highest one the sales reach', () => {
  assert.equal(tierForSales(tiers, 0), 0);
  assert.equal(tierForSales(tiers, 4999.99), 0);
  assert.equal(tierForSales(tiers, 5000), 1);
  assert.equal(tierForSales(tiers, 1e9), 2);
  assert.equal(tierIndex(tiers, 'gold'), 2);
  assert.equal(tierIndex(tiers, null), 0);
  assert.equal(tierIndex(tiers, 'gone'), 0);
});

test('ranking: more sales first, then more delivered, then who got there first, then the name', () => {
  const t = (d) => new Date(Date.UTC(2026, 11, d, 10));
  const rows = [
    { name: 'Dina', value: 5, delivered: 1, lastAt: t(10) },
    { name: 'Amr', value: 9, delivered: 0, lastAt: t(12) },
    { name: 'Omar', value: 5, delivered: 3, lastAt: t(15) },
    { name: 'Hana', value: 5, delivered: 1, lastAt: t(9) },
    { name: 'Badr', value: 5, delivered: 1, lastAt: null },
    { name: 'Aya', value: 5, delivered: 1, lastAt: null },
  ];
  assert.deepEqual([...rows].sort(byRank).map((r) => r.name), ['Amr', 'Omar', 'Hana', 'Dina', 'Aya', 'Badr']);
});

test('an upcoming round lists everyone with no rank yet', async () => {
  const users = [{ _id: 'a', name: 'A' }, { _id: 'b', name: 'B', partner: { tier: 'silver' } }];
  const { rows, stats } = await rankRound({ metric: 'sales', levels: [{ target: 1000 }] }, {}, { settings: {}, users, upcoming: true });
  assert.deepEqual(rows.map((r) => [r.rank, r.status, r.goal]), [[null, 'notStarted', 1000], [null, 'notStarted', 1000]]);
  assert.deepEqual(stats, { eligible: 2, joined: 0, reached: 0, close: 0, notStarted: 2 });
});

test('names on public boards are masked', () => {
  assert.equal(maskName('Sara Ahmed'), 'Sa*** A.');
  assert.equal(maskName('سارة'), 'سا***');
  assert.equal(maskName('  '), '—');
});

test('"near" counts partners on the level below at 70% or more of the next number', () => {
  const tiers = [{ key: 'basic', minMonthlySales: 0 }, { key: 'silver', minMonthlySales: 5000 }, { key: 'gold', minMonthlySales: 10000 }];
  const partners = [
    { _id: 'a', partner: { tier: 'basic' } },
    { _id: 'b', partner: { tier: 'basic' } },
    { _id: 'c', partner: { tier: 'basic' } },
    { _id: 'd', partner: { tier: 'silver' } },
    { _id: 'e', partner: {} },
  ];
  const sales = new Map([['a', 3500], ['b', 3499], ['c', 5000], ['d', 7000], ['e', 4000]]);
  // a and e (no tier = basic) are close to silver; c already reached it; d is on silver, 7000 is exactly 70% of gold.
  assert.deepEqual(nearCounts(tiers, partners, sales), [0, 2, 1]);
});

test('a finished round shows what each partner got, and amounts only to those who may see money', async () => {
  const { rankingWithAwards } = await import('../src/services/partners/challenges.js');
  const ranking = [{ partner: 'a', value: 12, goal: 10 }, { partner: 'b', value: 7, goal: 10 }];
  const awards = [
    { partner: 'a', level: 0, rewardType: 'points', value: 30, status: 'confirmed' },
    { partner: 'a', level: 1, rewardType: 'cash', value: 250, status: 'cancelled' },
  ];
  const [a, b] = rankingWithAwards(ranking, awards, { money: true });
  assert.deepEqual(a.awards.map((x) => [x.value, x.status]), [[30, 'confirmed'], [250, 'cancelled']]);
  assert.equal(a.percent, 100);
  assert.deepEqual([b.percent, b.awards], [70, []]);
  assert.ok(rankingWithAwards(ranking, awards)[0].awards.every((x) => !('value' in x)));
});
