// Automatic partner messages and saved groups: when a message is due, and who is in a group.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeLevel, nextNudge, nextWelcome } from '../src/services/partners/automation.js';
import { cleanRules, hasRule, matches } from '../src/services/partners/groups.js';
import * as mails from '../src/utils/emailTemplates/partnerTemplates.js';

const DAY = 864e5;
const now = new Date('2026-12-25T12:00:00Z');
const ago = (d) => new Date(+now - d * DAY);
const welcome = { enabled: true, since: ago(10), days: [1, 3, 5] };
const idle = { enabled: true, days: [3, 7, 14] };

test('the welcome is only for who joined after it was switched on', () => {
  assert.equal(nextWelcome({ since: ago(60), rules: welcome, now }), null);
  assert.equal(nextWelcome({ since: ago(2), rules: { ...welcome, enabled: false }, now }), null);
  assert.equal(nextWelcome({ since: null, rules: welcome, now }), null);
  assert.equal(nextWelcome({ since: ago(2), rules: welcome, now }), 0);
});

test('welcome messages come in order, on their days, never two together', () => {
  assert.equal(nextWelcome({ since: ago(0.5), rules: welcome, now }), null);
  assert.equal(nextWelcome({ since: ago(2), state: { welcomeStep: 1, welcomeAt: ago(1) }, rules: welcome, now }), null);
  assert.equal(nextWelcome({ since: ago(4), state: { welcomeStep: 1, welcomeAt: ago(3) }, rules: welcome, now }), 1);
  assert.equal(nextWelcome({ since: ago(9), state: { welcomeStep: 1, welcomeAt: ago(0.1) }, rules: welcome, now }), null);
  assert.equal(nextWelcome({ since: ago(9), state: { welcomeStep: 3, welcomeAt: ago(4) }, rules: welcome, now }), null);
});

test('a nudge goes once for each step of a quiet spell', () => {
  const due = (today, state) => nextNudge({ lastDay: '2026-12-01', state, rules: idle, today });
  assert.equal(due('2026-12-03'), null);
  assert.equal(due('2026-12-04'), 1);
  assert.equal(due('2026-12-05', { idleFrom: '2026-12-01', idleStep: 1 }), null);
  assert.equal(due('2026-12-08', { idleFrom: '2026-12-01', idleStep: 1 }), 2);
  assert.equal(due('2026-12-15', { idleFrom: '2026-12-01', idleStep: 2 }), 3);
  assert.equal(due('2027-03-01', { idleFrom: '2026-12-01', idleStep: 3 }), null);
  assert.equal(due('2026-12-15'), 3, 'after a gap only the latest one');
});

test('work after a nudge starts a new spell', () => {
  const state = { idleFrom: '2026-12-01', idleStep: 3 };
  assert.equal(nextNudge({ lastDay: '2026-12-16', state, rules: idle, today: '2026-12-18' }), null);
  assert.equal(nextNudge({ lastDay: '2026-12-16', state, rules: idle, today: '2026-12-19' }), 1);
  assert.equal(nextNudge({ lastDay: '2026-12-16', state, rules: { ...idle, enabled: false }, today: '2026-12-19' }), null);
});

test('close to a prize: 70% of the next level and not there yet', () => {
  const levels = [{ target: 10 }, { target: 20 }];
  assert.deepEqual([0, 6, 7, 9, 10, 13, 14, 20].map((n) => closeLevel(levels, n)), [null, null, 0, 0, null, null, 1, null]);
});

test('a partner is in a group when every rule holds', () => {
  const facts = { tier: 'gold', since: ago(10), lastSaleAt: ago(5), sales: 900, contents: 0, followUp: false };
  const is = (rules, f = facts) => matches(cleanRules(rules), f, now);
  assert.equal(is({ tiers: ['gold'], salesMin: 500 }), true);
  assert.equal(is({ tiers: ['gold'], salesMin: 1000 }), false);
  assert.equal(is({ salesMax: 0 }), false);
  assert.equal(is({ activity: 'selling' }), true);
  assert.equal(is({ activity: 'selling', days: 3 }), false);
  assert.equal(is({ activity: 'sleeping', days: 3 }), true);
  assert.equal(is({ activity: 'never' }), false);
  assert.equal(is({ activity: 'never' }, { ...facts, lastSaleAt: null }), true);
  assert.equal(is({ content: 'none' }), true);
  assert.equal(is({ content: 'made' }), false);
  assert.equal(is({ joinedDays: 7 }), false);
  assert.equal(is({ joinedDays: 14 }), true);
  assert.equal(is({ followUp: true }), false);
});

test('a group needs a rule', () => {
  assert.equal(hasRule(cleanRules({})), false);
  assert.equal(hasRule(cleanRules({ days: 7 })), false);
  assert.equal(hasRule(cleanRules({ salesMax: 0 })), true);
});

test('every automatic email has its words in both languages, and escapes names', () => {
  const values = { name: '<b>Ali', code: 'ALI10', rate: 20, amount: 120.5, challenge: '<i>C', metric: 'sales', missing: 300, rewardType: 'cash', value: 250, endsAt: now };
  const list = ['welcomeEarnEmail', 'welcomeShareEmail', 'welcomeStartEmail', 'firstSaleEmail', 'commissionReadyEmail', 'challengeCloseEmail'].map((n) => (o) => mails[n]({ ...values, ...o }));
  for (const step of [1, 2, 3]) list.push((o) => mails.idleEmail({ ...values, step, ...o }));
  for (const make of list) {
    const [ar, en] = [make({ locale: 'ar' }), make({ locale: 'en' })];
    assert.notEqual(ar.subject, en.subject);
    for (const m of [ar, en]) {
      assert.doesNotMatch(m.html, /undefined|NaN|\[object|<b>Ali|<i>C/);
      assert.match(m.html, /\/partners\/app/);
    }
    assert.doesNotMatch(en.text, /[\u0600-\u06ff]/);
  }
});

test('the starter groups are valid groups with their own keys', async () => {
  const { STARTER_GROUPS } = await import('../src/constants/partnerStarterGroups.js');
  const { default: PartnerGroup } = await import('../src/models/PartnerGroup.js');
  assert.equal(new Set(STARTER_GROUPS.map((g) => g.key)).size, STARTER_GROUPS.length);
  for (const g of STARTER_GROUPS) {
    const rules = cleanRules(g.rules);
    assert.ok(hasRule(rules));
    assert.equal(new PartnerGroup({ name: g.name, rules, seedKey: g.key }).validateSync(), undefined);
  }
});
