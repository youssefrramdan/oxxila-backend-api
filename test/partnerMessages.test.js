// Team messages: placeholders per partner and the button rules.
import assert from 'node:assert/strict';
import { teamMessageEmail } from '../src/utils/emailTemplates/partnerTemplates.js';
import { test } from 'node:test';
import { fillPlaceholders, isButtonPath, messageRow, normalizeButton, personalize } from '../src/services/partners/messages.js';

test('placeholders take the first name and the code, in Arabic or English', () => {
  const user = { name: 'محمد أحمد علي', referralCode: 'MO10' };
  const out = personalize({ title: 'أهلاً {الاسم}', body: 'Hi {name}, كودك {الكود} / {code}' }, user);
  assert.equal(out.title, 'أهلاً محمد');
  assert.equal(out.body, 'Hi محمد, كودك MO10 / MO10');
  assert.equal(fillPlaceholders('{ name }', { name: '' }), '');
  assert.equal(fillPlaceholders('{code}', { name: 'x', code: '$&' }), '$&');
});

test('the button must open a partner page', () => {
  assert.equal(isButtonPath('/partners/app/money'), true);
  assert.equal(isButtonPath('/partners/app'), true);
  for (const bad of ['/shop', '//evil.com', 'https://x.com', '/partners/application', '/partners/app x', '']) assert.equal(isButtonPath(bad), false, bad);
  assert.deepEqual(normalizeButton({ button: { label: ' افتح ', to: '/partners/app/money' } }), { label: 'افتح', to: '/partners/app/money' });
  assert.throws(() => normalizeButton({ button: { label: 'x', to: '/shop' } }));
  assert.throws(() => normalizeButton({ button: { label: '', to: '/partners/app' } }));
  assert.equal(normalizeButton({}), null);
});

test('the old link becomes a button, and old rows read the same', () => {
  assert.deepEqual(normalizeButton({ link: '/partners/app/levels' }), { label: 'افتح', to: '/partners/app/levels' });
  assert.throws(() => normalizeButton({ link: '//evil.com' }));
  const row = messageRow({ _id: 1, params: { title: 't', body: 'b', link: '/partners/app/money' }, createdAt: 'd' });
  assert.deepEqual(row.button, { label: 'افتح', to: '/partners/app/money' });
  assert.equal(row.important, false);
});

test('the email button opens what the message button opens, and the inbox without one', () => {
  const own = teamMessageEmail({ name: 'سارة محمود', title: 't', body: 'b', button: { label: 'شوف <الحملات>', to: '/partners/app/campaigns' } });
  assert.match(own.html, /\/partners\/app\/campaigns"/);
  assert.match(own.html, /شوف &lt;الحملات&gt;/);
  assert.match(teamMessageEmail({ name: 'سارة', title: 't', body: 'b' }).html, /\/partners\/app\/messages"/);
});
