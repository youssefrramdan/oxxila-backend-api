// src/utils/partnerEmails.js
//
// Short Arabic emails for certified partners (and the "new withdrawal" note to the team).
// Fire-and-forget: every sender logs instead of throwing.
import logger from '../config/logger.js';
import sendEmail from './email.js';
import { clientBaseUrl } from './loyalty.js';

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

const send = async (to, title, lines, cta) => {
  if (!to) return false;
  try {
    const html = layout({ title, lines, cta });
    const text = [title, ...lines.map((l) => l.replace(/<[^>]+>/g, ''))].join('\n');
    await sendEmail({ email: to, subject: title, html, text });
    return true;
  } catch (error) {
    logger.error(`Partner email "${title}" failed: ${error.message}`);
    return false;
  }
};

const partnerUrl = () => `${clientBaseUrl()}/account/partner`;
const firstName = (name) => safe(String(name || '').trim().split(/\s+/)[0] || '');

export const notifyPartnerWelcome = ({ user }) =>
  send(
    user.email,
    'بقيت شريك معتمد في أوكسيلا',
    [
      `أهلًا ${firstName(user.name)}،`,
      'من النهارده كل طلب بكودك بيكسّبك عمولة، وكمان في تحديات بتكسّبك فلوس زيادة كل يوم وكل أسبوع.',
      'افتح تاب "لوحة الشريك" في حسابك عشان تشوف كودك وتحدياتك.',
    ],
    { label: 'افتح لوحة الشريك', url: partnerUrl() }
  );

export const notifyPayoutMethodAdded = ({ user, method }) =>
  send(
    user.email,
    'اتضافت طريقة صرف جديدة لحسابك',
    [
      `اتضافت ${safe(METHOD[method.type] ?? method.type)} (${safe(maskAccount(method.account))}) كطريقة صرف في حسابك.`,
      'تقدر تسحب عليها بعد 24 ساعة. لو مش انت اللي ضفتها، امسحها من لوحة الشريك وكلّمنا فورًا.',
    ],
    { label: 'لوحة الشريك', url: partnerUrl() }
  );

export const notifyWithdrawalRequested = ({ user, request, settings }) => {
  const to = (settings?.partnerNotifyEmail || process.env.ORDER_NOTIFY_EMAIL || 'order@oxxilapharma.com').trim();
  return send(
    to,
    `طلب سحب جديد: ${money(request.amount)} — ${String(user.name || '').trim()}`,
    [
      `الشريك: <b>${safe(user.name)}</b> (${safe(user.email)})`,
      `المبلغ: <b>${money(request.amount)}</b>`,
      `طريقة الصرف: ${safe(METHOD[request.method.type])} — ${safe(request.method.account)}${request.method.holderName ? ` (${safe(request.method.holderName)})` : ''}`,
    ],
    { label: 'طلبات السحب', url: `${clientBaseUrl()}/admin/partners/withdrawals` }
  );
};

export const notifyWithdrawalUpdated = ({ request }) => {
  const user = request.partner;
  if (!user?.email) return Promise.resolve(false);
  const lines = {
    approved: [`طلب سحب ${money(request.amount)} اتوافق عليه، والتحويل في الطريق.`],
    paid: [
      `حوّلنالك ${money(request.amount)} على ${safe(METHOD[request.method.type])} (${safe(maskAccount(request.method.account))}).`,
      request.reference ? `رقم العملية: <b dir="ltr">${safe(request.reference)}</b>` : '',
    ].filter(Boolean),
    rejected: [`طلب سحب ${money(request.amount)} اترفض، والمبلغ رجع لرصيدك.`, request.adminNote ? `السبب: ${safe(request.adminNote)}` : ''].filter(Boolean),
  }[request.status];
  if (!lines) return Promise.resolve(false);
  const title = { approved: 'طلب السحب اتوافق عليه', paid: 'فلوسك اتحولت', rejected: 'طلب السحب اترفض' }[request.status];
  return send(user.email, title, [`أهلًا ${firstName(user.name)}،`, ...lines], { label: 'لوحة الشريك', url: partnerUrl() });
};
