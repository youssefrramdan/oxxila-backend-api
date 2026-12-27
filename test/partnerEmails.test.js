// Partner emails: which addresses can receive mail, what the mail server's log means, and when a send is tried again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { afterError, NEEDS_NEW_ADDRESS, shownStatus } from '../src/services/partners/mailQueue.js';
import { queueIdOf, readLog, reasonOf } from '../src/services/partners/mailLog.js';
import { cleanEmail, domainTakesMail, emailProblem, mailboxKey, suggestEmail } from '../src/utils/emailAddress.js';
import * as mails from '../src/utils/emailTemplates/partnerTemplates.js';

test('invisible marks copied with an address are removed', () => {
  assert.equal(cleanEmail(' Name9817@gmail.com\u202c\u200f'), 'name9817@gmail.com');
  assert.equal(cleanEmail('a@gmail.com\u064b'), 'a@gmail.com');
  assert.equal(emailProblem('name9817@gmail.com\u202c\u200f'), null);
});

test('bad, missing and misspelled addresses are told apart', () => {
  assert.equal(emailProblem(''), 'NO_EMAIL');
  assert.equal(emailProblem(null), 'NO_EMAIL');
  assert.equal(emailProblem('fb_1@oauth.facebook'), 'NO_EMAIL');
  for (const bad of ['a', 'a@b', 'a@@gmail.com', 'سارة@gmail.com', 'a..b@gmail.com', 'a@gmail.com,b@gmail.com']) assert.equal(emailProblem(bad), 'BAD_ADDRESS', bad);
  assert.equal(emailProblem('someone@gamil.com'), 'TYPO');
  assert.equal(suggestEmail('someone@gamil.com'), 'someone@gmail.com');
  for (const good of ['a.b+c@gmail.com', 'info@oxxilapharma.com', 'x@outlook.sa', 'x@mail.co.uk']) assert.equal(emailProblem(good), null, good);
});

test('one Gmail mailbox has one key, other providers keep their dots', () => {
  assert.equal(mailboxKey('Ahmed.M.32+shop@gmail.com'), mailboxKey('ahmedm32@googlemail.com'));
  assert.notEqual(mailboxKey('a.b@yahoo.com'), mailboxKey('ab@yahoo.com'));
});

test('only a clear answer from DNS refuses a domain', async () => {
  const fail = (code) => async () => { throw Object.assign(new Error(code), { code }); };
  assert.equal(await domainTakesMail('a@x.com', { resolveMx: async () => [{ exchange: 'mx.x.com' }] }), true);
  assert.equal(await domainTakesMail('a@x.com', { resolveMx: async () => [{ exchange: '' }] }), false);
  assert.equal(await domainTakesMail('a@x.com', { resolveMx: fail('ENOTFOUND'), resolve4: fail('ENOTFOUND') }), false);
  assert.equal(await domainTakesMail('a@x.com', { resolveMx: fail('ENODATA'), resolve4: async () => ['1.2.3.4'] }), true);
  assert.equal(await domainTakesMail('a@x.com', { resolveMx: fail('ESERVFAIL') }), true);
});

const LOG = String.raw`2026-12-27 14:18:21 1xhp4t-00000004aaa-1aaa <= noreplay@dash.oxxilapharma.com H=mail P=esmtpsa S=9253 id=partner-1-0@dash.oxxilapharma.com
2026-12-27 14:20:41 1xhp4t-00000004aaa-1aaa H=gmail-smtp-in.l.google.com [142.251.127.26]: SMTP timeout after initial connection: Connection timed out
2026-12-27 14:20:41 1xhp4t-00000004aaa-1aaa == one@gmail.com R=dnslookup T=remote_smtp defer (-53): retry time not reached for any host for 'gmail.com'
2026-12-27 15:44:44 1xhp4t-00000004aaa-1aaa => one@gmail.com R=dnslookup T=remote_smtp H=gmail-smtp-in.l.google.com X=TLS1.3:ECDHE:256 C="250 2.0.0 OK"
2026-12-27 15:44:44 1xhp4t-00000004aaa-1aaa Completed
2026-12-27 15:44:50 1xhp4u-00000004bbb-2bbb ** two@gmail.com R=dnslookup T=remote_smtp X=TLS1.3:ECDHE:256 CV=no: SMTP error from remote mail server after RCPT TO:<two@gmail.com>: 550-5.1.1 The email account that you tried to reach does not exist.\n550 5.1.1 NoSuchUser
2026-12-27 15:44:51 1xhp4u-00000004ccc-3ccc == three@gmail.com R=dnslookup T=remote_smtp defer (110): Connection timed out H=alt3.gmail-smtp-in.l.google.com`;

test('the log says who got it, who refused it and who is still waiting', () => {
  const { byId, byMessageId } = readLog(LOG);
  assert.equal(byId.get('1xhp4t-00000004aaa-1aaa').status, 'delivered');
  assert.equal(byId.get('1xhp4t-00000004aaa-1aaa').code, null);
  const failed = byId.get('1xhp4u-00000004bbb-2bbb');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.code, 'NO_MAILBOX');
  assert.match(failed.detail, /^SMTP error from remote mail server/);
  assert.deepEqual([byId.get('1xhp4u-00000004ccc-3ccc').status, byId.get('1xhp4u-00000004ccc-3ccc').code], ['sent', 'CONNECTION']);
  assert.equal(byMessageId.get('partner-1-0@dash.oxxilapharma.com'), '1xhp4t-00000004aaa-1aaa');
});

test('reasons and the queue number are read from real answers', () => {
  assert.equal(queueIdOf('250 OK id=1xhp4t-00000004lvm-2Twi'), '1xhp4t-00000004lvm-2Twi');
  assert.equal(queueIdOf('250 2.0.0 OK'), null);
  assert.equal(reasonOf("452-4.2.2 The recipient's inbox is out of storage space OverQuotaTemp"), 'MAILBOX_FULL');
  assert.equal(reasonOf('x@gmail.xn--com: Unrouteable address'), 'BAD_DOMAIN');
  assert.equal(reasonOf('511 sorry, no mailbox here by that name'), 'NO_MAILBOX');
  assert.equal(reasonOf('550 5.7.1 blocked as spam'), 'REFUSED');
  assert.equal(reasonOf('strange'), 'OTHER');
});

test('a server that is down is tried again later, a refusal is final', () => {
  const now = new Date('2026-12-27T12:00:00Z');
  const down = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ESOCKET' });
  assert.deepEqual([afterError(down, 1, now).status, +afterError(down, 1, now).nextAt - +now], ['queued', 60_000]);
  assert.equal(afterError(down, 5, now).status, 'failed');
  assert.equal(afterError(Object.assign(new Error('535'), { code: 'EAUTH', responseCode: 535 }), 1, now).status, 'queued');
  const refused = afterError(Object.assign(new Error('x'), { responseCode: 550, response: '550 Unrouteable address' }), 1, now);
  assert.deepEqual([refused.status, refused.code], ['failed', 'BAD_DOMAIN']);
  assert.ok(NEEDS_NEW_ADDRESS.includes('NO_MAILBOX') && !NEEDS_NEW_ADDRESS.includes('MAILBOX_FULL'));
});

test('an email our server took is not shown as delivered', () => {
  assert.deepEqual(['queued', 'sending', 'sent', 'delivered', 'failed'].map(shownStatus), ['pending', 'pending', 'pending', 'delivered', 'failed']);
});

test('the new notices are written in both languages', () => {
  for (const [name, values] of [['newSaleEmail', { amount: 40, base: 400 }], ['withdrawalRequestedEmail', { amount: 500, payoutDays: 3 }], ['codeIssuedEmail', { code: 'NADA10' }]]) {
    for (const locale of ['ar', 'en']) {
      const m = mails[name]({ locale, name: 'سارة', ...values });
      assert.ok(m.subject && m.text && !/undefined|NaN/.test(m.html + m.subject), `${name} ${locale}`);
    }
  }
});
