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

/** Accepted: the code, and one button to the onboarding. They sign in with their store account. */
export const partnerAcceptedEmail = ({ locale = 'ar', name, accountEmail, code, discount, rate, url }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const signIn = accountEmail ? `<b dir="ltr">${esc(accountEmail)}</b>` : en ? 'your Facebook account' : 'حسابك على فيسبوك';
  return mail(en ? "You're in, and your code is ready" : 'اتقبلت، وكودك جاهز', {
    locale,
    photo: 'serum',
    foot: FOOT.ignore[locale],
    body: `${ticket({ code, discount, rate, en })}${h1(en ? `Welcome ${who}, you're a partner now` : `أهلاً يا ${who}، بقيت شريك`)}${p(en ? 'Your code works from now. Open your dashboard, and in one minute we will show you how you earn and when your money arrives.' : 'كودك شغال من دلوقتي. افتح لوحتك، وفي دقيقة هتعرف بتكسب إزاي وفلوسك بتوصلك إمتى.')}${button(en ? 'Open your dashboard' : 'افتح لوحتك', url)}${small(en ? `Sign in with your store account: ${signIn}` : `ادخل بحسابك على المتجر: ${signIn}`)}`,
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

const amountText = (value, en) => `${Number(value).toLocaleString('en', { maximumFractionDigits: 2 })} ${en ? 'EGP' : 'ج'}`;

/** One title, a few paragraphs and one button. */
const simple = ({ locale, subject, title, lines, action, path }) =>
  mail(subject, { locale, foot: FOOT.ask[locale], body: `${h1(title)}${lines.map((l) => p(l)).join('')}${button(action, dashUrl(path))}` });

/** Welcome 1: how the money works. */
export const welcomeEarnEmail = ({ locale = 'ar', name, rate }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return simple({
    locale,
    subject: en ? 'How you earn with Oxxila' : 'بتكسب إزاي مع أوكسيلا',
    title: en ? `${who}, this is how you earn` : `يا ${who}، بتكسب كده`,
    lines: en
      ? [`You get <b>${rate}%</b> of every order that comes through you, after its discount and without shipping.`, 'The commission shows in your account when the order is placed. You can withdraw it once the order is delivered and its return period is over.']
      : [`ليك <b>${rate}%</b> من كل طلب ييجي عن طريقك، بعد الخصم ومن غير الشحن.`, 'العمولة بتظهر في حسابك أول ما الطلب يتعمل، وتقدر تسحبها بعد ما الطلب يوصل وفترة المرتجعات تخلص.'],
    action: en ? 'See how it works' : 'اعرف التفاصيل',
    path: '/knowledge/how/commission',
  });
};

/** Welcome 2: the code and the link. */
export const welcomeShareEmail = ({ locale = 'ar', name, code }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const c = `<b dir="ltr">${esc(code)}</b>`;
  return simple({
    locale,
    subject: en ? 'Your code and your link' : 'كودك ولينكك',
    title: en ? `${who}, there are two ways to share` : `يا ${who}، عندك طريقتين تشارك بيهم`,
    lines: en
      ? [`<b>Your code</b> ${c}: say it in a video or write it in a caption. The customer types it at checkout and gets a discount.`, '<b>Your link</b>: put it in your bio and stories. Whoever opens it and buys counts for you, with no code to type.']
      : [`<b>كودك</b> ${c}: قوله في الفيديو أو اكتبه في الوصف. العميل بيكتبه وهو بيشتري وبياخد خصم.`, '<b>لينكك</b>: حطه في البايو والستوري. اللي يفتحه ويشتري بيتحسب ليك من غير ما يكتب حاجة.'],
    action: en ? 'Get my link' : 'هات اللينك',
    path: '',
  });
};

/** Welcome 3: one thing to do now. */
export const welcomeStartEmail = ({ locale = 'ar', name }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return simple({
    locale,
    subject: en ? 'Your first step: one story' : 'أول خطوة: ستوري واحدة',
    title: en ? `${who}, start with one story` : `يا ${who}، ابدأ بستوري واحدة`,
    lines: en
      ? ['Pick a product you like, say in one sentence why, and add your link. Your visits show in your dashboard the same day.']
      : ['اختار منتج بتحبه، وقول في جملة ليه، وحط لينكك. الزيارات بتظهر في لوحتك في نفس اليوم.'],
    action: en ? 'Get my link' : 'هات اللينك',
    path: '',
  });
};

/** Nothing happened for some days. `step`: 1, 2 or 3. */
export const idleEmail = ({ locale = 'ar', name, step = 1 }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const [subject, line, action, path] = (
    en
      ? [
          ['Share your link today', 'Your link has been quiet for a few days. One story today is enough to bring it back.', 'Get my link', ''],
          ['Need an idea for a post?', 'It has been a while since your last visit or sale. We put ready ideas and pictures together for you: pick one and post it.', 'Open the ideas', '/knowledge'],
          ['Is something in your way?', 'We noticed you have been away. If something is not clear or not working, reply to this email and the team will help you.', 'Open my dashboard', ''],
        ]
      : [
          ['شارك لينكك النهارده', 'لينكك هادي بقاله كام يوم. ستوري واحدة النهارده كفاية ترجّع الحركة.', 'هات اللينك', ''],
          ['محتاج فكرة تنشرها؟', 'بقالك فترة من غير زيارات ولا مبيعات. جهزنالك أفكار وصور: اختار واحدة وانشرها.', 'شوف الأفكار', '/knowledge'],
          ['فيه حاجة واقفة معاك؟', 'لاحظنا إنك غايب بقالك فترة. لو فيه حاجة مش واضحة أو مش شغالة، رد على الإيميل ده والفريق هيساعدك.', 'افتح لوحتك', ''],
        ]
  )[step - 1];
  return simple({ locale, subject, title: en ? `Hi ${who}` : `أهلاً ${who}`, lines: [line], action, path });
};

/** The first order through a partner. */
export const firstSaleEmail = ({ locale = 'ar', name, amount }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return simple({
    locale,
    subject: en ? 'Your first sale is in' : 'أول بيعة ليك وصلت',
    title: en ? `Congrats ${who}, your first sale` : `مبروك يا ${who}، أول بيعة`,
    lines: en
      ? [`Someone just ordered through you. Your commission is <b>${amountText(amount, true)}</b>, yours to withdraw after the order is delivered and its return period is over.`]
      : [`فيه حد طلب عن طريقك. عمولتك <b>${amountText(amount)}</b>، وتقدر تسحبها بعد ما الطلب يوصل وفترة المرتجعات تخلص.`],
    action: en ? 'Open my money' : 'افتح فلوسي',
    path: '/money',
  });
};

/** Every sale after the first. */
export const newSaleEmail = ({ locale = 'ar', name, amount, base }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return simple({
    locale,
    subject: en ? `New sale: ${amountText(amount, true)} commission` : `بيعة جديدة: عمولتك ${amountText(amount)}`,
    title: en ? `${who}, you made a sale` : `يا ${who}، جاتلك بيعة جديدة`,
    lines: en
      ? [`An order of <b>${amountText(base, true)}</b> came through you. Your commission is <b>${amountText(amount, true)}</b>, yours to withdraw after the order is delivered and its return period is over.`]
      : [`وصل طلب بـ<b>${amountText(base)}</b> عن طريقك. عمولتك <b>${amountText(amount)}</b>، وتقدر تسحبها بعد ما الطلب يوصل وفترة المرتجعات تخلص.`],
    action: en ? 'Open my money' : 'افتح فلوسي',
    path: '/money',
  });
};

/** The withdrawal request reached the team. */
export const withdrawalRequestedEmail = ({ locale = 'ar', name, amount, payoutDays }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return simple({
    locale,
    subject: en ? `We got your withdrawal request: ${amountText(amount, true)}` : `طلب السحب وصلنا: ${amountText(amount)}`,
    title: en ? `${who}, your request is with us` : `يا ${who}، طلبك وصلنا`,
    lines: en
      ? [`You asked to withdraw <b>${amountText(amount, true)}</b>. We review it and send the money within ${payoutDays} days.`, 'If this was not you, reply to this email right away.']
      : [`طلبت تسحب <b>${amountText(amount)}</b>. هنراجعه ونحوّل الفلوس خلال ${payoutDays} أيام.`, 'لو مش انت اللي طلبت، رد على الإيميل ده فورًا.'],
    action: en ? 'Open my money' : 'افتح فلوسي',
    path: '/money',
  });
};

/** The partner's discount code was given or changed. */
export const codeIssuedEmail = ({ locale = 'ar', name, code }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return simple({
    locale,
    subject: en ? `Your code is ${code}` : `كودك ${code}`,
    title: en ? `${who}, your code is ready` : `يا ${who}، كودك جاهز`,
    lines: en ? [`Your discount code is <b dir="ltr">${esc(code)}</b> and it works from now.`] : [`كود الخصم بتاعك <b dir="ltr">${esc(code)}</b> وشغال من دلوقتي.`],
    action: en ? 'Open my dashboard' : 'افتح لوحتك',
    path: '',
  });
};

/** Commission that can be withdrawn now. */
export const commissionReadyEmail = ({ locale = 'ar', name, amount }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return simple({
    locale,
    subject: en ? `${amountText(amount, true)} added to your balance` : `نزل في رصيدك ${amountText(amount)}`,
    title: en ? `${who}, your commission is ready` : `يا ${who}، عمولتك جهزت`,
    lines: en
      ? [`<b>${amountText(amount, true)}</b> is now in the balance you can withdraw. Its orders were delivered and their return period is over.`]
      : [`<b>${amountText(amount)}</b> بقوا في الرصيد اللي تقدر تسحبه. طلباتهم وصلت وفترة المرتجعات خلصت.`],
    action: en ? 'Open my money' : 'افتح فلوسي',
    path: '/money',
  });
};

/** Close to a challenge prize. */
export const challengeCloseEmail = ({ locale = 'ar', name, challenge, metric, missing, rewardType, value, endsAt }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const n = Number(missing).toLocaleString('en');
  const left = metric === 'sales' ? (en ? `${amountText(missing, true)} of sales` : `مبيعات بـ${amountText(missing)}`) : en ? `${n} more` : `${n} كمان`;
  const v = Number(value).toLocaleString('en');
  const prize = rewardType === 'cash' ? amountText(value, en) : rewardType === 'points' ? (en ? `${v} points` : `${v} نقطة`) : en ? `+${v}% commission` : `+${v}% عمولة`;
  return simple({
    locale,
    subject: en ? `You are close in "${challenge}"` : `قربت تكسب «${challenge}»`,
    title: en ? `${who}, you are almost there` : `يا ${who}، قربت توصل`,
    lines: en
      ? [`You need <b>${left}</b> in <b>${esc(challenge)}</b> to win <b>${prize}</b>. It ends on ${esc(partnerDate(new Date(+new Date(endsAt) - 1), locale))}.`]
      : [`فاضلك <b>${left}</b> في <b>${esc(challenge)}</b> وتكسب <b>${prize}</b>. آخر يوم ${esc(partnerDate(new Date(+new Date(endsAt) - 1), locale))}.`],
    action: en ? 'See the challenge' : 'شوف التحدي',
    path: '/challenges',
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
export const teamMessageEmail = ({ locale = 'ar', name, title, body, button: action = null }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const paragraphs = String(body || '').split(/\n+/).filter(Boolean).map((line) => p(esc(line))).join('');
  return mail(title, {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(esc(title))}${p(en ? `Hi ${who},` : `أهلاً ${who}،`)}${paragraphs}${action ? button(esc(action.label), `${clientUrl()}${action.to}`) : button(en ? 'Open your dashboard' : 'افتح لوحتك', dashUrl('/messages'))}`,
  });
};

// ── Phase 4: campaigns, PR batches, gifts ──

const money = (n, en) => `${Number(n).toLocaleString('en')} ${en ? 'EGP' : 'ج'}`;
const noteBox = (label, text) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;background:${SOFT};border-radius:20px"><tr><td style="padding:20px 22px"><b style="font-size:17px;color:${INK}">${label}</b><br><span style="font-size:15px;line-height:1.75;color:${MUTED}">${esc(text)}</span></td></tr></table>`;
const names = (list) => (list || []).map(esc).join('، ');

/** A new campaign opened (or a boost started) for this partner. */
export const campaignNewEmail = ({ locale = 'ar', name, title, cash = 0, bundle = [], until = null, boost = null }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const lines = [
    boost ? [en ? 'Extra commission' : 'عمولة زيادة', `+${boost}%`] : null,
    cash > 0 ? [en ? 'Reward' : 'المكافأة', money(cash, en)] : null,
    bundle.length ? [en ? 'You also get' : 'وهتاخد كمان', names(bundle)] : null,
    until ? [en ? 'Apply until' : 'التقديم لحد', esc(partnerDate(until, locale))] : null,
  ].filter(Boolean);
  return mail(en ? `New campaign: ${title}` : `حملة جديدة: ${title}`, {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, a new campaign is open` : `يا ${who}، فيه حملة جديدة`)}${p(`<b>${esc(title)}</b>`)}${lines.length ? rows(lines, en) : ''}${button(en ? 'See the campaign' : 'شوف الحملة', dashUrl('/campaigns'))}${small(en ? 'You can switch these emails off from your account.' : 'تقدر توقف الإيميلات دي من حسابك.')}`,
  });
};

/** A PR batch opened: «اطلب منتجك، واعمل بيه محتوى». */
export const batchOpenEmail = ({ locale = 'ar', name, title, until = null }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? 'Request your product' : 'اطلب منتجك، واعمل بيه محتوى', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, the product batch is open` : `يا ${who}، باب الطلب فتح`)}${p(`<b>${esc(title)}</b>`)}${p(en ? `Tell us your idea. The best ideas come first.${until ? ` Apply until <b>${esc(partnerDate(until, locale))}</b>.` : ''}` : `احكيلنا فكرتك. أحسن الأفكار ليها الأولوية.${until ? ` التقديم لحد <b>${esc(partnerDate(until, locale))}</b>.` : ''}`)}${button(en ? 'Send your idea' : 'قدّم بفكرتك', dashUrl('/campaigns'))}`,
  });
};

/** An invitation (campaign or PR batch). */
export const inviteEmail = ({ locale = 'ar', name, title, message = '', reservedUntil = null }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? 'You are invited' : 'ليك دعوة من أوكسيلا', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, we picked you` : `يا ${who}، اخترناك`)}${p(`<b>${esc(title)}</b>`)}${message ? noteBox(en ? 'A word from the team' : 'كلمة من الفريق', message) : ''}${p(en ? `Your place is held${reservedUntil ? ` until <b>${esc(partnerDate(reservedUntil, locale))}</b>` : ''}. Accepting puts you in right away.` : `مكانك محجوز${reservedUntil ? ` لحد <b>${esc(partnerDate(reservedUntil, locale))}</b>` : ''}. موافقتك بتدخّلك على طول.`)}${button(en ? 'See the invitation' : 'شوف الدعوة', dashUrl('/campaigns'))}`,
  });
};

/** The answer to an application (campaign or PR batch). `result`: accepted | next | declined. */
export const resultEmail = ({ locale = 'ar', name, title, result, reason = '', isBatch = false }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const head = {
    accepted: en ? 'You are in' : 'مبروك، اتقبلت',
    next: en ? 'Moved to the next round' : 'اتنقلت للجولة الجاية',
    declined: en ? 'Not this time' : 'مش المرة دي',
  }[result];
  const text = {
    accepted: isBatch
      ? en ? 'Your product is on its way: we ship it to your address, and you get 14 days from the day it arrives.' : 'المنتج هيتشحن لعنوانك، ومعاك 14 يوم من يوم ما يوصلك.'
      : en ? 'You were chosen for this campaign. Everything you need is in your dashboard.' : 'اتختارت للحملة دي. كل اللي محتاجه في لوحتك.',
    next: en ? 'Your idea moved to the next round by itself. You do not need to apply again.' : 'اتنقل للجولة الجاية لوحده، مش محتاج تقدّم تاني.',
    declined: en ? 'We could not take this one. You can apply to any other campaign now.' : 'مقدرناش ناخد الطلب ده. تقدر تقدّم على أي حملة تانية دلوقتي.',
  }[result];
  return mail(`${head}: ${title}`, {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(`${head}${en ? `, ${who}` : `، ${who}`}`)}${p(`<b>${esc(title)}</b>`)}${p(text)}${result === 'declined' && reason ? noteBox(en ? 'A note from the team' : 'ملاحظة الفريق', reason) : ''}${button(en ? 'Open your dashboard' : 'افتح لوحتك', dashUrl('/campaigns'))}`,
  });
};

/** A gift from the team is on its way. */
export const giftSentEmail = ({ locale = 'ar', name, items = [], message = '', needsConfirm = true }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? 'A gift from Oxxila' : 'جايلك هدية من أوكسيلا', {
    locale,
    photo: 'serum',
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, a gift is coming` : `يا ${who}، جايلك هدية`)}${p(`<b>${names(items)}</b>`)}${message ? noteBox(en ? 'A word from the team' : 'رسالة من الفريق', message) : ''}${p(needsConfirm ? (en ? 'Confirm your address and we ship it.' : 'أكّد عنوانك وإحنا نبعتهولك.') : en ? 'We are preparing it for shipping.' : 'بنجهّزه للشحن.')}${button(en ? 'See the gift' : 'شوف الهدية', dashUrl('/products'))}`,
  });
};

/** The partner accepted but we have no address yet. */
export const addressNeededEmail = ({ locale = 'ar', name, title }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? 'Where should we send it?' : 'نبعتلك المنتج فين؟', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, we need your address` : `يا ${who}، محتاجين عنوانك`)}${p(en ? `You are in <b>${esc(title)}</b>. Add the address you want the product sent to and we ship it.` : `انت داخل في <b>${esc(title)}</b>. اكتب العنوان اللي عايز المنتج يوصله وإحنا نشحنه.`)}${button(en ? 'Add my address' : 'ضيف عنواني', dashUrl('/products'))}`,
  });
};

/** The product left our hands. */
export const productShippedEmail = ({ locale = 'ar', name, items = [], trackingNo = '' }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? 'Your product is on its way' : 'منتجك في الطريق', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, it is on its way` : `يا ${who}، المنتج في الطريق`)}${p(`<b>${names(items)}</b>`)}${trackingNo ? rows([[en ? 'Shipment number' : 'رقم الشحنة', esc(trackingNo), true]], en) : ''}${p(en ? 'When it arrives, tap "Received" in your dashboard. Your delivery time starts then.' : 'أول ما يوصلك دوس «وصلني» في لوحتك. ومن وقتها بيبدأ ميعاد التسليم.')}${button(en ? 'Follow the shipment' : 'تابع الشحنة', dashUrl('/products'))}`,
  });
};

// ── Phase 5: deliveries and content ──

const FORMAT_NAMES = { reel: ['ريل', 'reel'], post: ['بوست', 'post'], story: ['ستوري', 'story'] };
const formatName = (format, en) => FORMAT_NAMES[format]?.[en ? 1 : 0] ?? '';

/** Meta found a post that may be the partner's task: «هو ده؟». */
export const contentFoundEmail = ({ locale = 'ar', name, title, format }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? 'Is this your post?' : 'هو ده البوست بتاعك؟', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, we found your ${formatName(format, true)}` : `يا ${who}، لقينا ${formatName(format, false)} ليك`)}${p(en ? `It looks like the content for <b>${esc(title)}</b>. Tell us if it is.` : `شكله المحتوى بتاع <b>${esc(title)}</b>. قولنا لو هو ده.`)}${button(en ? 'Confirm' : 'أكّد', dashUrl('/deliveries'))}${small(en ? 'If you do not answer in a day and you have one open task, we link it for you.' : 'لو ماردّيتش خلال يوم وعندك مهمة واحدة مفتوحة، هنربطه إحنا.')}`,
  });
};

/** The team asked for a change in a content. */
export const contentChangesEmail = ({ locale = 'ar', name, title, note, format }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? 'A small change is needed' : 'محتاجين تعديل بسيط', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, one change please` : `يا ${who}، تعديل واحد لو سمحت`)}${p(`<b>${esc(title)}</b>${format ? ` · ${formatName(format, en)}` : ''}`)}${noteBox(en ? 'What to change' : 'المطلوب', note)}${button(en ? 'Fix and send again' : 'عدّل وسلّم تاني', dashUrl('/deliveries'))}`,
  });
};

/** The team needs the video itself. */
export const originalAskedEmail = ({ locale = 'ar', name, format, url }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? 'Send us the original video' : 'محتاجين الفيديو الأصلي', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, can you send the original?` : `يا ${who}، ممكن تبعت النسخة الأصلية؟`)}${p(en ? `We need your ${formatName(format, en)} as it is on your phone: full quality, with no app logo on it.` : `محتاجين ${formatName(format, en)} زي ما هو على موبايلك: بالجودة الكاملة ومن غير علامة أي تطبيق.`)}${url ? p(`<a href="${esc(url)}">${esc(url)}</a>`) : ''}${button(en ? 'Send the video' : 'ابعت الفيديو', dashUrl('/deliveries'))}${small(en ? 'Pick the file from your photos, not a copy saved from the app.' : 'اختار الملف من صور الموبايل، مش نسخة متحملة من التطبيق.')}`,
  });
};

const monthName = (month, en) => new Intl.DateTimeFormat(en ? 'en' : 'ar-EG-u-nu-latn', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));

/** Best video of the month. */
export const contestWonEmail = ({ locale = 'ar', name, month, prize }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const n = Number(prize).toLocaleString('en');
  return mail(en ? 'Your video is the best of the month' : 'فيديوك أفضل فيديو في الشهر', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `Congrats ${who}, you won` : `مبروك يا ${who}، كسبت`)}${p(en ? `Your video is the best of ${monthName(month, en)}. <b>${n} EGP</b> is in your wallet now.` : `فيديوك طلع أفضل فيديو في ${monthName(month, en)}، و<b>${n} ج</b> نزلوا في محفظتك.`)}${button(en ? 'Open my money' : 'افتح فلوسي', dashUrl('/money'))}`,
  });
};

/** The program terms changed. It informs; it does not ask for anything. */
export const termsUpdatedEmail = ({ locale = 'ar', name }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? 'We updated the partner program terms' : 'حدّثنا شروط برنامج الشركاء', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? 'The program terms are clearer now' : 'شروط البرنامج بقت أوضح')}${p(en ? `Hi ${who}, content you send us as a partner can be republished by Oxxila and used in its paid ads, with no end date.` : `أهلاً ${who}، المحتوى اللي بتبعته لنا كشريك، أوكسيلا تقدر تعيد نشره وتستخدمه في إعلاناتها المدفوعة، من غير مدة محددة.`)}${p(en ? 'If you have a question or do not agree, reply to this email and we will talk.' : 'لو عندك سؤال أو مش موافق، رد على الإيميل ده ونتكلم.')}${button(en ? 'Read the terms' : 'اقرا الشروط', `${clientUrl()}/terms`)}`,
  });
};

/** "N days left" for a delivery. */
export const deliveryReminderEmail = ({ locale = 'ar', name, title, deliverBy, daysLeft = 3 }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  return mail(en ? `${daysLeft} days left to deliver` : `فاضل ${daysLeft} أيام على التسليم`, {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, your delivery date is close` : `يا ${who}، ميعاد التسليم قرّب`)}${p(`<b>${esc(title)}</b>`)}${deliverBy ? rows([[en ? 'Deliver by' : 'آخر ميعاد', esc(partnerDate(new Date(deliverBy), locale)), true]], en) : ''}${button(en ? 'Send my content' : 'ابعت المحتوى', dashUrl('/deliveries'))}${small(en ? 'Need more time? You can ask once for extra days from the same page.' : 'محتاج وقت زيادة؟ تقدر تطلب أيام زيادة مرة واحدة من نفس الصفحة.')}`,
  });
};

/** The team answered a product problem. `action`: resend | cancel. */
export const problemAnsweredEmail = ({ locale = 'ar', name, title, action, note = '' }) => {
  const en = locale === 'en';
  const who = esc(firstName(name));
  const text =
    action === 'resend'
      ? en ? 'We are sending you a new product. Your delivery time starts again when it arrives.' : 'هنبعتلك منتج جديد. وميعاد التسليم هيبدأ من أول وقت يوصلك فيه.'
      : en ? 'We cancelled this task. It does not count against you.' : 'لغينا المهمة دي. ومش هتتحسب عليك.';
  return mail(en ? 'About your product problem' : 'بخصوص مشكلة المنتج', {
    locale,
    foot: FOOT.ask[locale],
    body: `${h1(en ? `${who}, we answered you` : `يا ${who}، رددنا عليك`)}${p(`<b>${esc(title)}</b>`)}${p(text)}${note ? noteBox(en ? 'A note from the team' : 'ملاحظة الفريق', note) : ''}${button(en ? 'Open my deliveries' : 'افتح تسليماتي', dashUrl('/deliveries'))}`,
  });
};

/** A short note to the team (daily upload reminder, new problem, a story about to vanish). */
export const teamNoteEmail = ({ name, subject, lines = [], path = '/partners/content' }) =>
  mail(subject, {
    locale: 'ar',
    foot: 'رسالة تلقائية لفريق أوكسيلا.',
    body: `${h1(esc(subject))}${p(`أهلاً ${esc(firstName(name))}،`)}${lines.map((l) => p(esc(l))).join('')}${button('افتح اللوحة', `${clientUrl()}/admin${path}`)}`,
  });
