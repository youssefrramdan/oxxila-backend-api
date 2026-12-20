// src/utils/emailTemplates/partnerTemplates.js
//
// Partner program emails in the dashboard's look. Tables + inline CSS so every mail client shows
// them; each has a plain-text twin. Wording is Arabic (Egyptian) or English.

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const INK = '#2d2852';
const MUTED = '#6d688f';
const VIOLET = '#6c55f2';
const SOFT = '#f4f1ff';
const FONT = "'IBM Plex Sans Arabic',Tahoma,Arial,sans-serif";

const clientUrl = () => (process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/$/, '');
const asset = (file) => `${(process.env.EMAIL_ASSETS_URL || process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/$/, '')}/email/${file}`;
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';

export const partnerDate = (date, locale) =>
  new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Cairo' }).format(date);

/** "10%" or "50 EGP" off, from the partner's live coupon. */
const off = (d, en) => (d.type === 'percentage' ? `${d.value}%` : `${d.value} ${en ? 'EGP' : 'ج'}`);

const h1 = (t) => `<h1 style="margin:0 0 8px;font-size:28px;line-height:1.35;font-weight:bold;color:${INK}">${t}</h1>`;
const p = (t, style = '') => `<p style="margin:0 0 20px;font-size:16px;line-height:1.75;color:#4d4778;${style}">${t}</p>`;
const small = (t) => `<p style="margin:0;font-size:14px;line-height:1.7;color:${MUTED}">${t}</p>`;
const button = (label, url) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px"><tr><td align="center" bgcolor="${VIOLET}" style="border-radius:99px"><a href="${esc(url)}" style="display:block;padding:17px 24px;font-size:17px;font-weight:bold;color:#ffffff;text-decoration:none;font-family:${FONT}">${label}</a></td></tr></table>`;

const rows = (list, en) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;background:${SOFT};border-radius:20px">${list
    .map(
      ([label, value, big], i) =>
        `<tr><td style="padding:14px 20px;font-size:15px;color:${MUTED};${i ? 'border-top:1px solid #e6dffc' : ''}">${label}</td><td align="${en ? 'right' : 'left'}" style="padding:14px 20px;font-size:${big ? 21 : 16}px;font-weight:bold;color:${big ? '#3b1d6e' : INK};${big ? 'letter-spacing:1px;' : ''}${i ? 'border-top:1px solid #e6dffc' : ''}"><span dir="${/^[\x20-\x7e]+$/.test(value) ? 'ltr' : en ? 'ltr' : 'rtl'}">${value}</span></td></tr>`
    )
    .join('')}</table>`;

const ticket = ({ code, discount, rate, en }) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 26px;background:#ffffff;border:2px solid #e2dbf8;border-radius:24px"><tr><td style="padding:18px 22px 14px"><div style="font-size:13px;color:${MUTED}">${en ? 'Your code' : 'كودك'}</div><div dir="ltr" style="font-size:36px;line-height:1.2;font-weight:bold;letter-spacing:2px;color:#3b1d6e;text-align:${en ? 'left' : 'right'}">${esc(code)}</div></td><td align="${en ? 'right' : 'left'}" style="padding:18px 22px 14px"><img src="${asset('oxxila-mark.png')}" width="44" alt="" style="display:block;border:0"></td></tr><tr><td colspan="2" style="padding:14px 22px 18px;border-top:2px dashed #dcd3fa;font-size:15px;color:${INK}">${
    en
      ? `${off(discount, true)} off for anyone who uses it. <b style="color:#14603a">You get ${rate}%</b>`
      : `خصم ${off(discount)} لأي حد يشتري بيه. <b style="color:#14603a">وليك ${rate}%</b>`
  }</td></tr></table>`;

const layout = ({ locale, title, photo, body, foot }) => {
  const en = locale === 'en';
  const head = photo
    ? `<tr><td><img src="${asset(`partners/${photo}.jpg`)}" width="640" alt="" style="display:block;width:100%;height:auto;border:0;border-radius:28px 28px 0 0"></td></tr>`
    : `<tr><td style="padding:32px 36px 0"><img src="${asset('oxxila-logo.png')}" width="132" alt="Oxxila" style="display:block;border:0"></td></tr>`;
  return `<!doctype html><html lang="${en ? 'en' : 'ar'}" dir="${en ? 'ltr' : 'rtl'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="margin:0;background:#ece8f6;font-family:${FONT};color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ece8f6"><tr><td align="center" style="padding:24px 12px 40px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:#ffffff;border-radius:28px;text-align:${en ? 'left' : 'right'}">
${head}
<tr><td style="padding:${photo ? 30 : 26}px 36px 34px">${body}</td></tr>
<tr><td style="padding:20px 36px;background:#f8f6ff;border-radius:0 0 28px 28px;font-size:14px;line-height:1.7;color:${MUTED}">${foot} <a href="${clientUrl()}" style="color:#4b36c6">oxxilapharma.com</a></td></tr>
</table></td></tr></table></body></html>`;
};

const FOOT = {
  ask: { ar: 'عندك سؤال؟ رد على الإيميل ده.', en: 'Have a question? Reply to this email.' },
  ignore: { ar: 'لو ماطلبتش تنضم، تجاهل الإيميل ده.', en: "If you didn't ask to join, ignore this email." },
};

/** Strip tags for the text part. */
const plain = (html) =>
  html
    .replace(/<style[\s\S]*?<\/style>|<head[\s\S]*?<\/head>/g, '')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g, '$2: $1')
    .replace(/<\/(p|h1|tr|div|table)>/g, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();

const mail = (subject, options) => {
  const html = layout({ ...options, title: subject });
  return { subject, html, text: plain(html) };
};

/** The application reached us. */
export const applicationReceivedEmail = ({ locale = 'ar', name, whatsapp, instagram, replyBy }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const list = [
    instagram ? [en ? 'Instagram' : 'إنستجرام', esc(instagram)] : null,
    [en ? 'WhatsApp' : 'الواتساب', esc(whatsapp)],
    [en ? 'Answer by' : 'آخر ميعاد للرد', esc(partnerDate(replyBy, locale))],
  ].filter(Boolean);
  return mail(en ? 'We got your application' : 'طلبك وصلنا', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `We got your application, ${who}` : `وصلنا طلبك يا ${who}`)}${p(en ? "Our team will look at your content and answer you here." : 'فريقنا هيشوف المحتوى بتاعك، ونرد عليك هنا.')}${rows(list, en)}${small(en ? 'Something wrong in the details? Reply and we will fix it.' : 'حاجة غلط في البيانات؟ رد علينا ونعدّلها.')}`,
  });
};

/**
 * Accepted. `signIn` is how they get in: 'temporary' (we opened the account: show the password),
 * 'store' (their store password) or 'social' (Google / Facebook account with no password).
 */
export const partnerAcceptedEmail = ({ locale = 'ar', name, email, code, discount, rate, signIn, password, days, loginUrl }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const temp = signIn === 'temporary';
  const intro = {
    temporary: en
      ? 'We made you a dashboard with your code, sales and money. Sign in the first time with:'
      : 'عملنالك لوحة فيها كودك ومبيعاتك وفلوسك. دي بيانات أول دخول:',
    store: en ? 'Sign in with the same email and password as your store account.' : 'ادخل لوحتك بنفس الإيميل والباسورد بتوع حسابك في المتجر.',
    social: en ? 'Sign in the same way as on the store, with Google or Facebook.' : 'ادخل لوحتك بنفس طريقة دخولك على المتجر: جوجل أو فيسبوك.',
  }[signIn];
  const second = {
    temporary: [en ? 'Temporary password' : 'الباسورد المؤقت', esc(password), true],
    store: [en ? 'Password' : 'الباسورد', en ? 'Your store password' : 'نفس باسورد المتجر'],
    social: [en ? 'Sign in with' : 'الدخول', en ? 'Google or Facebook' : 'جوجل أو فيسبوك'],
  }[signIn];
  const note = {
    temporary: en
      ? `This password is for the first sign-in only and works for ${days} days. After that you choose your own.`
      : `الباسورد ده لأول دخول بس وشغال ${days} أيام. بعدها هتختار باسورد بنفسك.`,
    store: en ? 'Forgot the password? You can change it from the sign-in page.' : 'نسيت الباسورد؟ تقدر تغيّره من صفحة الدخول.',
    social: en ? 'Choose the same account you use on the store.' : 'اختار نفس الحساب اللي بتدخل بيه على المتجر.',
  }[signIn];
  return mail(en ? "You're in, and your code is ready" : 'اتقبلت، وكودك جاهز', {
    locale,
    photo: temp ? 'cleanser' : 'serum',
    foot: FOOT.ignore[locale],
    body: `${ticket({ code, discount, rate, en })}${h1(en ? `Welcome ${who}, you're a partner now` : `أهلاً يا ${who}، بقيت شريك`)}${p(intro)}${rows([[en ? 'Email' : 'الإيميل', esc(email)], second], en)}${button(en ? 'Open your dashboard' : 'ادخل لوحتك', loginUrl)}${small(note)}`,
  });
};

/** Not this time. */
export const applicationRejectedEmail = ({ locale = 'ar', name, reason, tip, reapplyAt }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const box = tip
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;background:${SOFT};border-radius:20px"><tr><td style="padding:20px 22px"><b style="font-size:17px;color:${INK}">${en ? 'What helps next time' : 'إيه اللي يساعدك المرة الجاية'}</b><br><span style="font-size:15px;line-height:1.75;color:${MUTED}">${esc(tip)}</span></td></tr></table>`
    : '';
  return mail(en ? 'About your application' : 'بخصوص طلب انضمامك', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? "We can't accept it this time" : 'مش هنقدر نقبل طلبك المرة دي')}${p(`${en ? `Thank you for your time, ${who}.` : `شكراً يا ${who} على وقتك.`} ${esc(reason)}`)}${box}${p(en ? `You can apply again from <b>${esc(partnerDate(reapplyAt, locale))}</b>.` : `تقدر تقدّم تاني من <b>${esc(partnerDate(reapplyAt, locale))}</b>.`, 'margin-bottom:0')}`,
  });
};

const dashUrl = (path = '') => `${clientUrl()}/partners/app${path}`;

/** The partner reached a higher level. */
export const levelUpEmail = ({ locale = 'ar', name, tierName, rate }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? `You moved up to ${tierName}` : `مبروك، بقيت ${tierName}`, {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `Congrats ${who}, you are ${esc(tierName)} now` : `مبروك يا ${who}، بقيت ${esc(tierName)}`)}${p(en ? `Your commission is <b>${rate}%</b> from your next order. Earlier orders keep their old rate.` : `عمولتك <b>${rate}%</b> من أول طلب بعد دلوقتي. الطلبات اللي قبل كده بتفضل زي ما هي.`)}${button(en ? 'Open your dashboard' : 'افتح لوحتك', dashUrl('/levels'))}`,
  });
};

/** The partner reached a challenge goal. */
export const challengeWonEmail = ({ locale = 'ar', name, challenge, rewardType, value }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const n = Number(value).toLocaleString('en');
  const prize =
    rewardType === 'cash' ? (en ? `${n} EGP` : `${n} ج`) : rewardType === 'points' ? (en ? `${n} points` : `${n} نقطة`) : en ? `+${n}% commission` : `+${n}% عمولة`;
  const when = rewardType === 'cash' ? (en ? 'It reaches your wallet once the orders are delivered.' : 'بتنزل في محفظتك بعد ما الطلبات توصل.') : rewardType === 'points' ? (en ? 'The points are added once the orders are delivered.' : 'النقاط بتتضاف بعد ما الطلبات توصل.') : en ? 'It applies until the end of the round.' : 'شغالة لحد آخر الجولة.';
  return mail(en ? `You won "${challenge}"` : `كسبت «${challenge}»`, {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `Congrats ${who}, you made it` : `مبروك يا ${who}، وصلت`)}${p(en ? `You reached the goal of <b>${esc(challenge)}</b> and won <b>${prize}</b>. ${when}` : `وصلت لهدف <b>${esc(challenge)}</b> وكسبت <b>${prize}</b>. ${when}`)}${button(en ? 'See your challenges' : 'شوف تحدياتك', dashUrl('/challenges'))}`,
  });
};

/** A week before a level may drop. */
export const levelWarnEmail = ({ locale = 'ar', name, tierName, nextName, missing, until, rate }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const money = `${Number(missing).toLocaleString('en')} ${en ? 'EGP' : 'ج'}`;
  return mail(en ? 'Your level may drop soon' : 'مستواك ممكن ينزل', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, keep your ${esc(tierName)} level` : `يا ${who}، حافظ على مستواك ${esc(tierName)}`)}${p(en ? `You need <b>${money}</b> more in delivered sales before <b>${esc(partnerDate(until, locale))}</b> to stay ${esc(tierName)}. Otherwise your commission goes to ${esc(nextName)} (${rate}%).` : `فاضلك <b>${money}</b> مبيعات اتسلّمت قبل <b>${esc(partnerDate(until, locale))}</b> وتفضل ${esc(tierName)}. لو مالحقتش، عمولتك هتبقى ${rate}% (${esc(nextName)}).`)}${button(en ? 'Share your code' : 'شوف لوحتك', dashUrl())}`,
  });
};

/** The team stopped the code. */
export const partnerSuspendedEmail = ({ locale = 'ar', name, code, reason }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? 'Your code is paused' : 'كودك واقف دلوقتي', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, your code ${esc(code)} is paused` : `يا ${who}، كودك ${esc(code)} واقف`)}${p(`${en ? 'Reason:' : 'السبب:'} ${esc(reason)}`)}${p(en ? 'Your balance stays yours and you can still withdraw it. Reply to this email if this looks wrong.' : 'فلوسك بتفضل ليك وتقدر تسحبها عادي. لو ده غلط، رد على الإيميل ده ونراجعه معاك.', 'margin-bottom:0')}`,
  });
};

/** The code is back. */
export const partnerReactivatedEmail = ({ locale = 'ar', name, code }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? 'Your code is back' : 'كودك رجع يشتغل', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, ${esc(code)} works again` : `يا ${who}، ${esc(code)} رجع يشتغل`)}${p(en ? 'Orders placed with it earn commission again from now on.' : 'أي طلب بيه من دلوقتي بيحسبلك عمولة تاني.')}${button(en ? 'Open your dashboard' : 'افتح لوحتك', dashUrl())}`,
  });
};

/** A message the team wrote (sent by email only when the team ticks it). */
export const teamMessageEmail = ({ locale = 'ar', name, title, body }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const paragraphs = String(body || '').split(/\n+/).filter(Boolean).map((line) => p(esc(line))).join('');
  return mail(title, {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(esc(title))}${p(en ? `Hi ${who},` : `أهلاً ${who}،`)}${paragraphs}${button(en ? 'Open your dashboard' : 'افتح لوحتك', dashUrl('/notifications'))}`,
  });
};

/** Forgot password, asked from the partner login. */
export const partnerResetEmail = ({ locale = 'ar', name, url, minutes }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? 'Choose a new password' : 'اختار باسورد جديد', {
    locale,
    foot: en ? "If you didn't ask for this, ignore this email. Your password stays the same." : 'لو ماطلبتش ده، تجاهل الإيميل. الباسورد بتاعك هيفضل زي ما هو.',
    body: `${h1(en ? `Hi ${who}` : `أهلاً يا ${who}`)}${p(en ? 'Tap the button to choose a new password for your partner account.' : 'دوس على الزرار واختار باسورد جديد لحساب الشريك بتاعك.')}${button(en ? 'Choose a new password' : 'اختار باسورد جديد', url)}${small(en ? `The link works for ${minutes} minutes and only once.` : `اللينك شغال ${minutes} دقيقة، ومرة واحدة بس.`)}`,
  });
};
