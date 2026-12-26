import assert from 'node:assert/strict';
import test from 'node:test';
import { assertReadyToOpen, opensLater } from '../src/services/partners/campaigns/index.js';
import { campaignMax, fits, isSpent, overBudget } from '../src/services/partners/budget.js';
import { salesOf } from '../src/services/partners/content/products.js';
import { owesVideo, partnerMaySendFile } from '../src/services/partners/content/content.js';
import { contestMonth, contestState, contestWindow, lastMonth, rankEntries } from '../src/services/partners/contest.js';
import { campaignLimited, campaignWarnings, challengeLimited, challengeWarnings } from '../src/services/partners/workReview.js';

const campaign = (more = {}) => ({ kind: 'content', status: 'open', places: 5, reward: { cash: 200, bundle: [{ product: 'p', qty: 2 }] }, ...more });

test('a campaign can cost the full reward of every place', () => {
  assert.deepEqual(campaignMax(campaign()), { cash: 1000, units: 10 });
  assert.deepEqual(campaignMax(campaign({ places: null })), { cash: 0, units: 0 });
});

test('a budget covers every place, or says how many it covers', () => {
  assert.equal(overBudget(campaign()), null);
  assert.equal(overBudget(campaign({ budget: { cash: 1000, units: 10 } })), null);
  assert.deepEqual(overBudget(campaign({ budget: { cash: 700, units: 10 } })), { cash: { need: 1000, budget: 700 }, places: 3 });
  assert.equal(overBudget(campaign({ budget: { cash: 700, units: 4 } })).places, 2);
  assert.equal(overBudget(campaign({ budget: { cash: 0, units: null } })).places, 0);
  assert.equal(overBudget({ kind: 'boost', boost: { budget: 1 } }), null);
});

test('a prize is given only while the budget has room, to the piaster', () => {
  assert.equal(fits(null, 99999, 1), true);
  assert.equal(fits(500, 400, 100), true);
  assert.equal(fits(500, 400.01, 100), false);
  assert.equal(fits(0.3, 0.1, 0.2), true);
  const c = { budget: { cash: 500, points: null }, levels: [{ rewardType: 'cash', value: 100 }, { rewardType: 'cash', value: 300 }, { rewardType: 'points', value: 50 }] };
  assert.equal(isSpent(c, { cash: 400, points: 9000 }), false);
  assert.equal(isSpent(c, { cash: 450, points: 0 }), true);
});

test('the review points at what needs a decision: late dates, spent budgets and an open boost', () => {
  const now = new Date('2026-12-25');
  assert.deepEqual(campaignWarnings(campaign(), now), ['noBudget']);
  assert.deepEqual(campaignWarnings(campaign({ budget: { cash: 1000, units: 10 } }), now), []);
  assert.deepEqual(campaignWarnings({ kind: 'boost', status: 'running', boost: { budget: null }, endsAt: '2027-01-01' }, now), ['noBudget']);
  assert.deepEqual([campaignLimited(campaign()), campaignLimited(campaign({ budget: { cash: 1000, units: 10 } })), campaignLimited(campaign({ budget: { cash: 1000 } }))], [false, true, false]);
  assert.deepEqual(campaignWarnings(campaign({ budget: { cash: 1000, units: 10 }, applyUntil: '2026-12-01', resultAt: '2026-12-02' }), now), ['applyPassed', 'resultPassed']);
  assert.deepEqual(campaignWarnings({ kind: 'boost', status: 'running', boost: { budget: 5 } }, now), ['noEnd']);
  const daily = { period: 'day', levels: [{ rewardType: 'points', value: 50 }] };
  assert.deepEqual(challengeWarnings(daily, { cash: 0, points: 900 }, now), ['noBudget']);
  assert.equal(challengeLimited(daily), false);
  assert.deepEqual(challengeWarnings({ ...daily, budget: { points: 920 } }, { cash: 0, points: 900 }, now), ['spent']);
  assert.deepEqual(challengeWarnings({ ...daily, budget: { points: 900 }, period: 'range', endsAt: '2026-12-20' }, { cash: 0, points: 0 }, now), ['endPassed']);
  assert.deepEqual(challengeWarnings({ levels: [{ rewardType: 'boost', value: 5 }], endsAt: '2027-01-01' }, { cash: 0, points: 0 }, now), []);
});

const entry = (id, stars, views, likes, at = '2026-12-05') => ({ _id: id, rating: stars ? { stars } : null, stats: { views, likes }, review: { at } });

test('the contest mixes the rating of the team with the numbers of the post', () => {
  const rows = rankEntries([entry('a', 3, 1000, 100), entry('b', 5, 100, 10), entry('c', null, 5000, 900)], 60);
  assert.deepEqual(rows.map((r) => [r._id, r.rank]), [['b', 1], ['a', 2], ['c', 3]]);
  assert.equal(rows[1].score, Math.round((60 * 0.6 + 40 * (0.5 * 0.2 + 0.5 * (100 / 900))) * 100) / 100);
  assert.equal(rankEntries([entry('a', 3, 1000, 100), entry('b', 5, 100, 10)], 0)[0]._id, 'a');
});

test('no numbers and no entries do not break the ranking; equal scores go to the first approved', () => {
  assert.deepEqual(rankEntries([], 60), []);
  const rows = rankEntries([{ ...entry('late', 4), stats: {} }, { ...entry('early', 4, undefined, undefined, '2026-12-01'), stats: undefined }], 60);
  assert.deepEqual(rows.map((r) => r._id), ['early', 'late']);
  assert.equal(rows[0].score, 48);
  assert.equal(rows[0].noStats, true);
});

test('a contest month runs on Cairo time', () => {
  assert.equal(contestMonth('2026-12').end.toISOString(), '2026-12-31T22:00:00.000Z');
  assert.equal(contestMonth('2026-07').start.toISOString(), '2026-06-30T21:00:00.000Z');
  assert.equal(contestMonth(null, new Date('2026-12-31T22:30:00Z')).key, '2027-01');
  assert.equal(lastMonth(new Date('2027-01-10T00:00:00Z')), '2026-12');
});

test('a partner may send the original when it is missing, copied from the platform, or asked for', () => {
  const c = (file, status = 'approved') => ({ status, file });
  assert.equal(partnerMaySendFile(c({ state: 'none' })), true);
  assert.equal(partnerMaySendFile(c({ state: 'saved' }), { source: 'meta_download' }), true);
  assert.equal(partnerMaySendFile(c({ state: 'saved' }), { source: 'admin_upload' }), false);
  assert.equal(partnerMaySendFile(c({ state: 'saved', askedAt: new Date() }), { source: 'admin_upload' }), true);
  assert.equal(partnerMaySendFile(c({ state: 'none' }, 'rejected')), false);
});

test('sales of a product carry their share of the discount and the returns', () => {
  const order = { subtotal: 400, discountAmount: 40, returnedAmount: 0, items: [{ product: 'a', price: 100, quantity: 1 }, { product: 'b', price: 150, quantity: 2 }] };
  assert.deepEqual(salesOf([order], ['b']), { orders: 1, units: 2, sales: 270 });
  assert.deepEqual(salesOf([order], ['z']), { orders: 0, units: 0, sales: 0 });
});

test('the contest starts and ends by itself, on Cairo days', () => {
  const rules = { enabled: true, startDay: '2026-12-10', endDay: '2026-12-20' };
  const at = (iso, more = {}) => contestState({ ...rules, ...more }, new Date(iso));
  assert.deepEqual([at('2026-12-09T21:59:59Z'), at('2026-12-09T22:00:00Z'), at('2026-12-20T21:59:59Z'), at('2026-12-20T22:00:00Z')], ['scheduled', 'running', 'running', 'ended']);
  assert.equal(at('2026-12-15T00:00:00Z', { enabled: false }), 'off');
  assert.equal(contestState({ enabled: true, startDay: null, endDay: null }), 'running');
  const win = contestWindow(contestMonth('2026-12'), rules);
  assert.deepEqual([win.start.toISOString(), win.end.toISOString()], ['2026-12-09T22:00:00.000Z', '2026-12-20T22:00:00.000Z']);
  // A month it did not run in takes nobody.
  const jan = contestWindow(contestMonth('2027-01'), rules);
  assert.equal(+jan.start, +jan.end);
  assert.deepEqual(contestWindow(contestMonth('2026-12'), {}), contestMonth('2026-12'));
});

test('a delivery whose promised video never came is not complete', () => {
  const c = (file, more = {}) => ({ format: 'reel', task: { item: 'x' }, file: { state: 'none', expectedAt: new Date(), ...file }, ...more });
  assert.equal(owesVideo(c()), true);
  assert.equal(owesVideo(c({ state: 'saved' })), false);
  assert.equal(owesVideo(c({ noFile: { reason: 'deleted' } })), false);
  // Deliveries from before the video was asked for, and free content.
  assert.equal(owesVideo(c({ expectedAt: null })), false);
  assert.equal(owesVideo(c({}, { task: { kind: 'none', item: null } })), false);
});

test('a campaign waits for its opening time, which comes before applications close', () => {
  const now = new Date('2026-12-26T10:00:00Z');
  const c = campaign({ content: { types: ['reel'] }, applyUntil: '2027-01-10', openAt: '2027-01-01' });
  assert.equal(opensLater(c, now), true);
  assert.equal(opensLater(c, new Date('2027-01-01')), false);
  assert.equal(opensLater(campaign(), now), false);
  assert.equal(opensLater({ kind: 'boost', openAt: '2027-01-01' }, now), false);
  assert.doesNotThrow(() => assertReadyToOpen(c));
  assert.throws(() => assertReadyToOpen({ ...c, openAt: '2027-01-10' }), (e) => e.code === 'INCOMPLETE' && e.details.includes('openAt'));
});
