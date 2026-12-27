// src/services/partners/emails.js
//
// Short Arabic emails for certified partners (and the "new withdrawal" note to the team).
// Fire-and-forget: every sender logs instead of throwing.
import logger from '../../config/logger.js';
import { clientBaseUrl } from '../../utils/loyalty.js';
import { emailProblem } from '../../utils/emailAddress.js';
import { contactEmail } from './access.js';
import { queueEmail } from './mailQueue.js';

const safe = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const money = (n) => `${Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })} ج.م`;
const METHOD = { wallet: 'محفظة إلكترونية', instapay: 'إنستاباي', bank: 'حساب بنكي' };
const maskAccount = (a) => {
  const s = String(a || '');
  return s.length <= 4 ? s : `•••• ${s.slice(-4)}`;
};

const layout = ({ title, lines, cta }) => `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${safe(title)}</title></head>
<body style="margin:0;background:#f5f6ff;font-family:Tahoma,Arial,sans-serif;color:#5d5a88">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border:1px solid #e5e7eb;border-radius:18px">
<tr><td style="padding:26px 28px;text-align:right">
<div style="font-family:Georgia,serif;font-size:24px;color:#9179d2;margin-bottom:14px">Oxxila</div>
<h1 style="font-size:19px;color:#2e2b55;margin:0 0 12px">${safe(title)}</h1>
${lines.map((l) => `<p style="font-size:15px;line-height:1.8;margin:0 0 8px">${l}</p>`).join('')}
${cta ? `<p style="margin:20px 0 4px"><a href="${safe(cta.url)}" style="display:inline-block;background:#7b65fb;color:#fff;text-decoration:none;border-radius:999px;padding:11px 24px;font-weight:bold">${safe(cta.label)}</a></p>` : ''}
</td></tr></table></td></tr></table></body></html>`;

const send = async ({ to, type, partner = null }, title, lines, cta) => {
  try {
    const html = layout({ title, lines, cta });
    const text = [title, ...lines.map((l) => l.replace(/<[^>]+>/g, ''))].join('\n');
    return await queueEmail({ partner, type, to, subject: title, html, text });
  } catch (error) {
    logger.error(`Partner email "${title}" failed: ${error.message}`);
    return false;
  }
};

const partnerUrl = () => `${clientBaseUrl()}/partners/app`;
const firstName = (name) => safe(String(name || '').trim().split(/\s+/)[0] || '');

/** Money goes to the account's own address; an account without a usable one uses the partner's contact address. */
const moneyAddress = (user) => (emailProblem(user.email) ? contactEmail(user).catch(() => '') : user.email);

export const notifyPayoutMethodAdded = async ({ user, method }) =>
  send(
    { to: await moneyAddress(user), type: 'payoutMethodAdded', partner: user._id },
    'اتضافت طريقة صرف جديدة لحسابك',
    [
      `اتضافت ${safe(METHOD[method.type] ?? method.type)} (${safe(maskAccount(method.account))}) كطريقة صرف في حسابك.`,
      'تقدر تسحب عليها من دلوقتي. لو مش انت اللي ضفتها، امسحها من لوحة الشريك وكلّمنا فورًا.',
    ],
    { label: 'لوحة الشريك', url: partnerUrl() }
  );

export const notifyWithdrawalRequested = ({ user, request }) => {
  const to = (process.env.PARTNER_WITHDRAWAL_EMAIL || process.env.ORDER_NOTIFY_EMAIL || 'order@oxxilapharma.com').trim();
  return send(
    { to, type: 'withdrawalTeam' },
    `طلب سحب جديد: ${money(request.amount)} — ${String(user.name || '').trim()}`,
    [
      `الشريك: <b>${safe(user.name)}</b> (${safe(user.email)})`,
      `المبلغ: <b>${money(request.amount)}</b>`,
      `طريقة الصرف: ${safe(METHOD[request.method.type])} — ${safe(request.method.account)}${request.method.holderName ? ` (${safe(request.method.holderName)})` : ''}`,
    ],
    { label: 'طلبات السحب', url: `${clientBaseUrl()}/admin/partners/withdrawals` }
  );
};

const MAIL_TYPE = { approved: 'withdrawalApproved', paid: 'withdrawalPaid', rejected: 'withdrawalRejected' };

export const notifyWithdrawalUpdated = async ({ request }) => {
  const user = request.partner;
  if (!user) return false;
  const lines = {
    approved: [`طلب سحب ${money(request.amount)} اتوافق عليه، والتحويل في الطريق.`],
    paid: [
      `حوّلنالك ${money(request.amount)} على ${safe(METHOD[request.method.type])} (${safe(maskAccount(request.method.account))}).`,
      request.reference ? `رقم العملية: <b dir="ltr">${safe(request.reference)}</b>` : '',
    ].filter(Boolean),
    rejected: [`طلب سحب ${money(request.amount)} اترفض، والمبلغ رجع لرصيدك.`, request.adminNote ? `السبب: ${safe(request.adminNote)}` : ''].filter(Boolean),
  }[request.status];
  if (!lines) return false;
  const title = { approved: 'طلب السحب اتوافق عليه', paid: 'فلوسك اتحولت', rejected: 'طلب السحب اترفض' }[request.status];
  return send({ to: await moneyAddress(user), type: MAIL_TYPE[request.status], partner: user._id }, title, [`أهلًا ${firstName(user.name)}،`, ...lines], { label: 'لوحة الشريك', url: partnerUrl() });
};
