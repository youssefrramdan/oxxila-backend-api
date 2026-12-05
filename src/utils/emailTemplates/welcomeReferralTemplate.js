// src/utils/emailTemplates/welcomeReferralTemplate.js

/**
 * Welcome / invite email — matches the storefront's light theme (lavender page, white cards,
 * #5d5a88 text, #7b65fb pill buttons, serif headings, the "Oxxila" wordmark from the header).
 * Inline CSS + tables for email clients. `variant: 'existing'` is the one-off email to customers
 * who joined before the points program existed.
 */
const safe = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

// Storefront light-theme tokens (Oxxila/src/styles/tokens.css).
const C = {
  page: '#f5f6ff',
  card: '#ffffff',
  border: '#e5e7eb',
  text: '#5d5a88',
  muted: '#9491b8',
  soft: '#f0edff',
  brand: '#7b65fb',
  brandSoft: '#c0b5de',
  logoO: '#9179d2',
};

const welcomeReferralTemplate = ({
  locale = 'ar',
  variant = 'welcome', // 'welcome' | 'existing'
  name,
  code,
  discountType = 'percentage',
  discountValue = 10,
  minOrderAmount = 0,
  signupBonusPoints = 0,
  firstOrderPoints = 0,
  repeatCustomerPoints = 0,
  ownPurchasePoints = 0,
  inviteUrl,
  rewardsUrl,
  shopUrl,
} = {}) => {
  const isAr = locale !== 'en';
  const tr = (en, ar) => (isAr ? ar : en);
  const dir = isAr ? 'rtl' : 'ltr';
  const start = isAr ? 'right' : 'left';
  const firstName = String(name || '').trim().split(/\s+/)[0] || '';
  // LRM marks keep "10%" from rendering as "%10" inside Arabic text.
  const lrm = isAr ? '‎' : '';
  const discountLabel =
    discountType === 'percentage'
      ? `${lrm}${discountValue}%${lrm}`
      : `${Number(discountValue).toFixed(0)} ${tr('EGP', 'ج.م')}`;
  const shareText = tr(
    `Use my code ${code} on Oxxila and get ${discountLabel} off your order: ${inviteUrl}`,
    `استخدم كودي ${code} على أوكسيلا واحصل على خصم ${discountLabel} على طلبك: ${inviteUrl}`,
  );
  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(shareText)}`;
  const fontBody = isAr
    ? "'IBM Plex Sans Arabic','Segoe UI',Tahoma,Arial,sans-serif"
    : "'Segoe UI','Helvetica Neue',Arial,sans-serif";
  const fontHeading = isAr ? fontBody : "'New York',Georgia,'Times New Roman',serif";

  const subject =
    variant === 'existing'
      ? tr(`${firstName ? `${firstName}, y` : 'Y'}our Oxxila invite code is ready`, `${firstName ? `${firstName}، ` : ''}كود الدعوة الخاص بك في أوكسيلا جاهز`)
      : tr(`Welcome to Oxxila${firstName ? `, ${firstName}` : ''}`, `أهلًا بك في أوكسيلا${firstName ? ` يا ${firstName}` : ''}`);

  const greeting = firstName ? tr(`Hi ${firstName},`, `أهلًا ${firstName}،`) : tr('Hi,', 'أهلًا،');
  const heading =
    variant === 'existing'
      ? tr('Your personal invite code', 'كود الدعوة الخاص بك')
      : tr('Welcome to Oxxila', 'أهلًا بك في أوكسيلا');
  const intro =
    variant === 'existing'
      ? tr(
          'We have launched Oxxila Points. Share your personal code with friends: they save on their orders, and you collect points to spend on discounts, free shipping and free products.',
          'أطلقنا نقاط أوكسيلا. شارك كودك الشخصي مع أصدقائك: يحصلون على خصم على طلباتهم، وتجمع أنت نقاطًا تستبدلها بخصومات وشحن مجاني ومنتجات مجانية.',
        )
      : tr(
          'Thank you for joining us. Below is your personal invite code. Share it with friends and earn points every time it is used.',
          'شكرًا لانضمامك إلينا. هذا كود الدعوة الخاص بك، شاركه مع أصدقائك واكسب نقاطًا في كل مرة يُستخدم فيها.',
        );

  const steps = [
    [tr('Share your code', 'شارك كودك'), tr('Send your code or invite link to friends and family.', 'أرسل الكود أو رابط الدعوة لأصدقائك وعائلتك.')],
    [
      tr(`Friends save ${discountLabel}`, `أصدقاؤك يوفّرون ${discountLabel}`),
      tr('The code works on every order, and you can use it yourself too.', 'الكود يعمل على كل طلب، ويمكنك استخدامه بنفسك أيضًا.'),
    ],
    [
      tr('You earn points', 'تكسب نقاطًا'),
      tr(
        `${firstOrderPoints} points for a new customer's first order, ${repeatCustomerPoints} for returning customers and ${ownPurchasePoints} on your own orders, added once the order is delivered.`,
        `${firstOrderPoints} نقطة لأول طلب لعميل جديد، و${repeatCustomerPoints} للعملاء الحاليين، و${ownPurchasePoints} على طلباتك، وتُضاف بعد توصيل الطلب.`,
      ),
    ],
    [tr('Redeem rewards', 'استبدل مكافآتك'), tr('Discounts, free shipping and free products, straight from your account.', 'خصومات وشحن مجاني ومنتجات مجانية مباشرة من حسابك.')],
  ];

  const stepRows = steps
    .map(
      ([title, body], index) => `
              <tr>
                <td width="40" valign="top" style="padding:0 0 18px;">
                  <div style="width:28px;height:28px;border-radius:14px;background:${C.soft};color:${C.brand};font-size:13px;font-weight:600;line-height:28px;text-align:center;font-family:${fontBody};">${index + 1}</div>
                </td>
                <td valign="top" style="padding:3px 0 18px;text-align:${start};font-family:${fontBody};">
                  <p style="margin:0 0 2px;font-size:15px;font-weight:600;color:${C.text};">${safe(title)}</p>
                  <p style="margin:0;font-size:13px;line-height:1.6;color:${C.muted};">${safe(body)}</p>
                </td>
              </tr>`,
    )
    .join('');

  const html = `<!DOCTYPE html>
<html lang="${isAr ? 'ar' : 'en'}" dir="${dir}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="light" />
    <meta name="supported-color-schemes" content="light" />
    <title>${safe(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background:${C.page};-webkit-font-smoothing:antialiased;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">
      ${safe(tr(`Your code ${code} gives friends ${discountLabel} off and earns you points.`, `كودك ${code} يمنح أصدقاءك خصم ${discountLabel} ويكسبك نقاطًا.`))}
    </div>

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${C.page};">
      <tr>
        <td align="center" style="padding:36px 16px 40px;">

          <!-- Wordmark (as in the site header) -->
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;">
            <tr>
              <td align="center" style="padding:0 0 24px;">
                <a href="${safe(shopUrl)}" style="text-decoration:none;font-family:Poppins,'Segoe UI',Arial,sans-serif;font-size:30px;font-weight:700;letter-spacing:0.3px;" dir="ltr">
                  <span style="color:${C.logoO};">O</span><span style="color:${C.brandSoft};">xxila</span>
                </a>
              </td>
            </tr>
          </table>

          <!-- Card -->
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0"
            style="max-width:560px;background:${C.card};border:1px solid ${C.border};border-radius:24px;" dir="${dir}">
            <tr>
              <td style="padding:40px 40px 8px;text-align:${start};font-family:${fontBody};">
                <p style="margin:0 0 6px;font-size:15px;color:${C.muted};">${safe(greeting)}</p>
                <h1 style="margin:0 0 14px;font-family:${fontHeading};font-size:28px;font-weight:500;line-height:1.25;color:${C.text};">${safe(heading)}</h1>
                <p style="margin:0;font-size:15px;line-height:1.75;color:${C.text};">${safe(intro)}</p>
              </td>
            </tr>

            <!-- Invite code -->
            <tr>
              <td style="padding:26px 40px 0;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${C.soft};border:1px dashed ${C.brandSoft};border-radius:18px;">
                  <tr>
                    <td align="center" style="padding:24px 20px 22px;font-family:${fontBody};">
                      <p style="margin:0 0 10px;font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:${C.muted};">
                        ${tr('Your invite code', 'كود الدعوة')}
                      </p>
                      <p dir="ltr" style="margin:0;font-family:'SFMono-Regular',Consolas,'Courier New',monospace;font-size:30px;font-weight:700;letter-spacing:5px;color:${C.brand};">${safe(code)}</p>
                      <p style="margin:12px 0 0;font-size:14px;color:${C.text};">
                        ${safe(tr(`Friends get ${discountLabel} off every order`, `يحصل أصدقاؤك على خصم ${discountLabel} على كل طلب`))}
                        ${minOrderAmount > 0 ? `<span style="color:${C.muted};"> &middot; ${safe(tr(`orders over ${minOrderAmount} EGP`, `للطلبات فوق ${minOrderAmount} ج.م`))}</span>` : ''}
                      </p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Actions -->
            <tr>
              <td align="center" style="padding:24px 40px 4px;font-family:${fontBody};">
                <a href="${safe(inviteUrl)}" style="display:inline-block;background:${C.brand};color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:14px 30px;border-radius:999px;">
                  ${tr('Share your invite link', 'شارك رابط الدعوة')}
                </a>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:12px 40px 0;font-family:${fontBody};font-size:13px;color:${C.muted};">
                <a href="${safe(whatsappUrl)}" style="color:${C.brand};text-decoration:none;font-weight:600;">${tr('Send on WhatsApp', 'أرسله على واتساب')}</a>
                <span style="padding:0 8px;color:${C.border};">|</span>
                <span dir="ltr" style="color:${C.muted};">${safe(String(inviteUrl).replace(/^https?:\/\//, ''))}</span>
              </td>
            </tr>

            ${
              signupBonusPoints > 0 && variant === 'welcome'
                ? `
            <tr>
              <td style="padding:28px 40px 0;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-top:1px solid ${C.border};">
                  <tr>
                    <td style="padding:22px 0 0;text-align:${start};font-family:${fontBody};">
                      <p style="margin:0;font-size:14px;color:${C.text};">
                        ${safe(tr('Welcome gift', 'هدية الترحيب'))}:
                        <strong style="color:${C.brand};">${safe(tr(`${signupBonusPoints} points`, `${signupBonusPoints} نقطة`))}</strong>
                        ${safe(tr('are already in your account.', 'أُضيفت إلى حسابك.'))}
                      </p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>`
                : ''
            }

            <!-- How it works -->
            <tr>
              <td style="padding:28px 40px 8px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-top:1px solid ${C.border};">
                  <tr>
                    <td style="padding:24px 0 16px;text-align:${start};font-family:${fontHeading};font-size:18px;color:${C.text};">
                      ${tr('How it works', 'كيف يعمل')}
                    </td>
                  </tr>
                </table>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" dir="${dir}">
                  ${stepRows}
                </table>
              </td>
            </tr>

            <tr>
              <td style="padding:8px 40px 40px;text-align:${start};font-family:${fontBody};">
                <a href="${safe(rewardsUrl)}" style="display:inline-block;border:1px solid ${C.brandSoft};color:${C.text};text-decoration:none;font-size:14px;font-weight:600;padding:12px 24px;border-radius:999px;">
                  ${tr('View your points', 'عرض نقاطك')}
                </a>
              </td>
            </tr>
          </table>

          <!-- Footer -->
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;">
            <tr>
              <td align="center" style="padding:24px 16px 0;font-family:${fontBody};font-size:12px;line-height:1.8;color:${C.muted};">
                <a href="${safe(shopUrl)}" style="color:${C.muted};text-decoration:underline;">${tr('Shop', 'المتجر')}</a>
                &nbsp;&middot;&nbsp;
                <a href="${safe(rewardsUrl)}" style="color:${C.muted};text-decoration:underline;">${tr('Points & rewards', 'النقاط والمكافآت')}</a>
                <br />
                ${tr('You are receiving this email because you have an Oxxila account.', 'تصلك هذه الرسالة لأن لديك حسابًا على أوكسيلا.')}
                <br />&copy; ${new Date().getFullYear()} Oxxila
              </td>
            </tr>
          </table>

        </td>
      </tr>
    </table>
  </body>
</html>`;

  const text = [
    greeting,
    '',
    heading,
    intro,
    '',
    `${tr('Your invite code', 'كود الدعوة')}: ${code}`,
    tr(`Friends get ${discountLabel} off every order.`, `يحصل أصدقاؤك على خصم ${discountLabel} على كل طلب.`),
    `${tr('Invite link', 'رابط الدعوة')}: ${inviteUrl}`,
    signupBonusPoints > 0 && variant === 'welcome'
      ? tr(`Welcome gift: ${signupBonusPoints} points are already in your account.`, `هدية الترحيب: ${signupBonusPoints} نقطة أُضيفت إلى حسابك.`)
      : '',
    '',
    `${tr('View your points', 'عرض نقاطك')}: ${rewardsUrl}`,
  ]
    .filter((line, index, all) => line !== '' || all[index - 1] !== '')
    .join('\n');

  return { subject, html, text };
};

export default welcomeReferralTemplate;
