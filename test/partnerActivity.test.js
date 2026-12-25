import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withoutMoney } from '../src/controllers/partners/activity.controller.js';

test('the log hides every amount from someone who may not see partner money', () => {
  const row = { summary: 'x', changes: {
    cash: { from: 100, to: 200 }, budgetCash: { from: null, to: 5000 }, places: { from: 3, to: 5 },
    approved: { from: null, to: { places: 5, cash: 200, budgetCash: 5000, budgetUnits: 10 } },
    levels: { from: '3: 100 cash, 5: 50 points', to: '3: 150.5 cash' },
  } };
  assert.deepEqual(withoutMoney(row).changes, {
    places: { from: 3, to: 5 },
    approved: { from: null, to: { places: 5, budgetUnits: 10 } },
    levels: { from: '3: cash, 5: 50 points', to: '3: cash' },
  });
});

test('an entry without changes stays as it is', () => assert.deepEqual(withoutMoney({ summary: 'x', changes: null }), { summary: 'x', changes: null }));
