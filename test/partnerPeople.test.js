import assert from 'node:assert/strict';
import test from 'node:test';
import { entryProgress, rankPeople } from '../src/services/partners/campaigns/people.js';
import { hideEarned, idleGroup, leadersOf, sortIdle } from '../src/services/partners/challengePeople.js';

const row = (partner, rank, status) => ({ partner, name: partner, code: partner, rank, status });
const rounds = [
  { periodStart: '2026-12-22', ranking: [row('sara', 1, 'reached'), row('laila', 2, 'started')] },
  { periodStart: '2026-12-21', ranking: [row('laila', 1, 'reached')] },
  { periodStart: '2026-12-20', ranking: [row('laila', 1, 'reached'), row('sara', 2, 'close')] },
];

test('the best partners over all rounds: reached most often first, with what they earned', () => {
  const awards = [
    { partner: 'laila', rewardType: 'points', value: 50 },
    { partner: 'laila', rewardType: 'points', value: 50 },
    { partner: 'sara', rewardType: 'cash', value: 10.5 },
    { partner: 'laila', rewardType: 'boost', value: 5 },
    { partner: 'gone', rewardType: 'cash', value: 99 },
  ];
  const list = leadersOf(rounds, awards);
  assert.deepEqual(list.map((p) => [p.rank, p.partner, p.joined, p.reached, p.firsts]), [[1, 'laila', 3, 2, 2], [2, 'sara', 2, 1, 1]]);
  assert.deepEqual([list[0].points, list[0].boosts, list[1].cash], [100, 1, 10.5]);
  assert.equal(list[0].lastRound, '2026-12-22');
  assert.deepEqual(leadersOf([]), []);
  assert.equal('cash' in hideEarned(list[1]) || 'points' in hideEarned(list[1]), false);
});

test('who has not started is in one group, the likeliest to come back first', () => {
  assert.deepEqual([idleGroup({ times: 2, sells: false }), idleGroup({ times: 0, sells: true }), idleGroup({ times: 0, sells: false })], ['before', 'sells', 'never']);
  const list = sortIdle([
    { name: 'z', group: 'never', times: 0 },
    { name: 'old', group: 'before', times: 9, lastRound: '2026-11-01' },
    { name: 'b', group: 'sells', times: 0 },
    { name: 'new', group: 'before', times: 1, lastRound: '2026-12-20' },
  ]);
  assert.deepEqual(list.map((r) => r.name), ['new', 'old', 'b', 'z']);
});

test('a content campaign: sent, finished, late, and why someone has not started', () => {
  const c = { kind: 'content', content: { count: 2 } };
  const e = (state, more = {}) => ({ status: 'accepted', delivery: { state, count: 2, anyOf: ['reel'] }, ...more });
  const post = (status, format = 'reel') => ({ status, format, createdAt: '2026-12-01' });
  const see = (entry, posts) => { const p = entryProgress(entry, c, posts); return [p.state, p.value, p.group, p.late, p.waiting]; };
  assert.deepEqual(see(e('due'), [post('approved'), post('in_review')]), ['started', 1, null, false, 1]);
  assert.deepEqual(see(e('due'), [post('approved', 'story')]), ['notStarted', 0, 'toDeliver', false, 0]);
  assert.deepEqual(see(e('done'), [post('approved'), post('approved'), post('approved')]), ['reached', 2, null, false, 0]);
  assert.deepEqual(see(e('waiting_product'), []), ['notStarted', 0, 'noProduct', false, 0]);
  assert.deepEqual(see(e('late'), []), ['notStarted', 0, 'late', true, 0]);
  assert.deepEqual(see(e('quit'), []), ['notStarted', 0, 'quit', false, 0]);
  // Marked finished by hand, without posts.
  assert.deepEqual(see({ status: 'done', delivery: null }, []), ['reached', 2, null, false, 0]);
});

test('a sales campaign: the target, close to it, and no sales yet', () => {
  const c = { kind: 'sales', sales: { target: 10 } };
  const see = (sales, status = 'accepted') => { const p = entryProgress({ status, sales }, c); return [p.state, p.value, p.group]; };
  assert.deepEqual(see({ value: 10, reached: true }), ['reached', 10, null]);
  assert.deepEqual(see({ value: 7 }), ['close', 7, null]);
  assert.deepEqual(see({ value: 1 }), ['started', 1, null]);
  assert.deepEqual(see(null), ['notStarted', 0, 'noSales']);
});

test('people are ranked: finished, then the nearest, then who moved first', () => {
  const p = (name, state, value, lastAt = null) => ({ name, state, value, goal: 4, lastAt });
  const list = rankPeople([p('half', 'started', 2, '2026-12-03'), p('done', 'reached', 4), p('three', 'close', 3), p('early', 'started', 2, '2026-12-01')]);
  assert.deepEqual(list.map((r) => [r.rank, r.name]), [[1, 'done'], [2, 'three'], [3, 'early'], [4, 'half']]);
});
