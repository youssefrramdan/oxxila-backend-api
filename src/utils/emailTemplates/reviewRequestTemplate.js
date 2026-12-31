// src/utils/emailTemplates/reviewRequestTemplate.js
//
// Asks a customer what they think of what they received. The words stay neutral on purpose: everyone is asked, good or
// bad, and nothing is given in return.
import { emailImageUrl } from './emailImage.js';

const safe = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** `items`: `{ nameAr, nameEn, name, image, url }`, one per product. `needsAccount`: they ordered without one. */
const reviewRequestTemplate = ({ locale = 'ar', name = '', orderId, items = [], needsAccount = false } = {}) => {
  const isAr = locale !== 'en';
  const tr = (en, ar) => (isAr ? ar : en);
  const shortId = String(orderId || '').slice(-8).toUpperCase();
  const itemName = (item) => (isAr ? item.nameAr || item.name : item.nameEn || item.name) || item.name || '';

  const intro = tr(
    'You have had your Oxxila order for a few days now. What do you think of it? Your honest opinion, good or bad, helps other customers choose and helps us improve.',
    'مرّت أيام على استلامك طلبك من أوكسيلا. ما رأيك فيه؟ رأيك الصادق، إيجابيًا كان أو سلبيًا، يساعد غيرك على الاختيار ويساعدنا على التحسين.'
  );
  const signIn = needsAccount
    ? tr('Writing a review needs an Oxxila account. Creating one takes a minute.', 'كتابة التقييم تحتاج إلى حساب على أوكسيلا، وإنشاؤه يستغرق دقيقة.')
    : tr('If you are asked to sign in, you will come straight back to the review.', 'إذا طُلب منك تسجيل الدخول فستعود بعده إلى التقييم مباشرة.');
  const help = tr(
    'Is something wrong with your order? Reply to this email and our team will help you.',
    'هل واجهتك مشكلة في الطلب؟ رُدّ على هذه الرسالة وسيساعدك فريقنا.'
  );
  const once = tr(
    'You received this email because your Oxxila order was delivered. We ask once for each order.',
    'وصلتك هذه الرسالة لأنك استلمت طلبًا من أوكسيلا. نسألك مرة واحدة فقط عن كل طلب.'
  );
  const write = tr('Write a review', 'اكتب تقييمك');

  const rows = items
    .map((item) => {
      const src = emailImageUrl(item.image, 128);
      const img = src
        ? `<img src="${safe(src)}" alt="" width="64" height="64" border="0" style="display:block;width:64px;height:64px;border-radius:10px;border:1px solid #2a2a42;" />`
        : '<div style="width:64px;height:64px;border-radius:10px;background:#1f1f36;border:1px solid #2a2a42;"></div>';
      return `
              <tr>
                <td style="padding:16px 0;border-bottom:1px solid #2a2a42;">
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                    <tr>
                      <td width="80" style="vertical-align:top;">${img}</td>
                      <td style="vertical-align:top;">
                        <p style="margin:0 0 12px;font-size:15px;font-weight:600;color:#ffffff;line-height:1.45;">${safe(itemName(item))}</p>
                        <a href="${safe(item.url)}" style="display:inline-block;padding:11px 24px;background:#7c3aed;color:#ffffff;text-decoration:none;border-radius:10px;font-weight:600;font-size:14px;">${write}</a>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>`;
    })
    .join('');

  const subject = tr('What do you think of your Oxxila order?', 'ما رأيك في طلبك من أوكسيلا؟');
  const hello = `${tr('Hi', 'مرحبًا')}${name ? ` <strong style="color:#ffffff;">${safe(name)}</strong>` : ''}${tr(',', '،')}`;

  const html = `<!DOCTYPE html>
<html lang="${isAr ? 'ar' : 'en'}" dir="${isAr ? 'rtl' : 'ltr'}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta name="supported-color-schemes" content="dark" />
    <title>${subject}</title>
  </head>
  <body style="margin:0;padding:0;background:#0b0b14;font-family:'Segoe UI','Helvetica Neue',Arial,sans-serif;color:#eaeaf2;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${tr('Good or bad, your honest opinion helps.', 'رأيك الصادق يهمنا، إيجابيًا كان أو سلبيًا.')}</div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0b0b14;padding:32px 12px;">
      <tr>
        <td align="center">
          <div style="padding-bottom:24px;font-family:Georgia,'Times New Roman',serif;font-size:34px;font-weight:700;color:#a78bfa;letter-spacing:1px;line-height:1;">Oxxila</div>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#161626;border:1px solid #2a2a42;border-radius:20px;overflow:hidden;">
            <tr>
              <td style="height:4px;background:#7c3aed;font-size:0;line-height:0;">&nbsp;</td>
            </tr>
            <tr>
              <td dir="${isAr ? 'rtl' : 'ltr'}" style="padding:32px 24px;text-align:${isAr ? 'right' : 'left'};">
                <h1 style="margin:0 0 8px;font-size:24px;font-weight:600;color:#ffffff;line-height:1.35;">${subject}</h1>
                <p style="margin:0 0 20px;font-size:13px;color:#8d8da8;">${tr('Order', 'الطلب')} <span dir="ltr">#${safe(shortId)}</span></p>
                <p style="margin:0 0 10px;font-size:15px;line-height:1.7;color:#c9c9d6;">${hello}</p>
                <p style="margin:0 0 12px;font-size:15px;line-height:1.7;color:#c9c9d6;">${intro}</p>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0">${rows}
                </table>
                <p style="margin:20px 0 0;font-size:13px;line-height:1.7;color:#8d8da8;">${signIn}</p>
                <p style="margin:16px 0 0;padding:14px 16px;background:#10101c;border:1px solid #2a2a42;border-radius:10px;font-size:14px;line-height:1.7;color:#c9c9d6;">${help}</p>
              </td>
            </tr>
          </table>
          <p dir="${isAr ? 'rtl' : 'ltr'}" style="max-width:560px;margin:24px auto 0;font-size:12px;line-height:1.7;color:#8d8da8;">${once}</p>
        </td>
      </tr>
    </table>
  </body>
</html>
`;

  const text = [
    `${tr('Hi', 'مرحبًا')}${name ? ` ${name}` : ''}${tr(',', '،')}`,
    intro,
    ...items.map((item) => `${itemName(item)}\n${write}: ${item.url}`),
    signIn,
    help,
    once,
  ].join('\n\n');

  return { subject, html, text };
};

export default reviewRequestTemplate;
