// src/utils/emailTemplates/adminNewOrderTemplate.js

/**
 * HTML for the "new order" email sent to the orders team.
 * Arabic, right-to-left, storefront light theme (tokens in Oxxila/src/styles/tokens.css).
 *
 * Built for webmail (Roundcube, Gmail, Outlook): layout is nested tables only, every style is
 * inline, every text cell carries align="right" + dir (some clients drop <body dir>), numbers sit
 * in their own dir="ltr" spans so they never flip a row, and product images are absolute https
 * JPEG thumbnails with alt text and fixed width/height (no object-fit / flex / grid).
 */
import { formatAdminOrderNumber } from '../adminActivityLabels.js';
import { emailImageUrl } from './emailImage.js';

/** Storefront light-theme tokens, copied by value (email clients have no CSS variables). */
const C = {
  page: '#f5f6ff',
  card: '#ffffff',
  muted: '#f7f7fb',
  tint: '#f0edff',
  border: '#e6e2f3',
  text: '#5d5a88',
  textStrong: '#2f2c57',
  textSoft: '#8d8ab0',
  accent: '#7b65fb',
  accentSoft: '#c0b5de',
  success: '#1e8e3e',
  successBg: '#e6f4ea',
  warning: '#8a6a00',
  warningBg: '#fdf6d8',
};

const FONT = "'IBM Plex Sans Arabic','Segoe UI',Tahoma,Arial,sans-serif";

const safe = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const amount = (n) => {
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

/** "613.00 ج.م" with the number kept left-to-right inside the Arabic line. */
const money = (n) => `<span dir="ltr" style="unicode-bidi:embed;">${amount(n)}</span> ج.م`;
/** Discount amount: the minus stays attached to the number inside the RTL line. */
const moneyOff = (n) => `<span dir="ltr" style="unicode-bidi:embed;">−${amount(n)}</span> ج.م`;
const moneyText = (n) => `${amount(n)} ج.م`;

const paymentInfo = (method, status) => {
  if (status === 'paid') {
    return { label: method === 'card' ? 'مدفوع بالبطاقة' : 'مدفوع', color: C.success, bg: C.successBg };
  }
  if (method === 'cod') return { label: 'الدفع عند الاستلام — لم يُدفع', color: C.warning, bg: C.warningBg };
  return { label: 'في انتظار الدفع', color: C.warning, bg: C.warningBg };
};

const pill = ({ label, color, bg }) =>
  `<span style="display:inline-block;padding:5px 12px;border-radius:999px;background:${bg};color:${color};font-size:12px;font-weight:700;line-height:1.3;">${safe(label)}</span>`;

/** Right-aligned text cell; every cell repeats direction because clients drop inherited dir. */
const td = (content, style = '', attrs = '') =>
  `<td align="right" dir="rtl" ${attrs} style="text-align:right;font-family:${FONT};${style}">${content}</td>`;
const tdLeft = (content, style = '', attrs = '') =>
  `<td align="left" dir="rtl" ${attrs} style="text-align:left;font-family:${FONT};white-space:nowrap;${style}">${content}</td>`;

const sectionLabel = (text) =>
  `<p dir="rtl" style="margin:0 0 10px;font-size:13px;font-weight:700;color:${C.textSoft};text-align:right;">${text}</p>`;

const adminNewOrderTemplate = ({
  orderId,
  adminOrderUrl,
  logoUrl,
  markUrl,
  customerName,
  customerEmail,
  items = [],
  subtotal,
  shippingPrice,
  discountAmount = 0,
  couponDiscountAmount = null,
  promotionDiscountAmount = null,
  storeCreditApplied = 0,
  totalPrice,
  couponCode,
  paymentMethod,
  paymentStatus,
  shippingAddress,
  createdAt,
  createdByAdmin = false,
} = {}) => {
  // Same reference the dashboard shows (#OX-A910).
  const orderNo = formatAdminOrderNumber(orderId);
  const itemCount = items.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
  const payment = paymentInfo(paymentMethod, paymentStatus);
  const dateStr = createdAt
    ? new Date(createdAt).toLocaleString('ar-EG-u-nu-latn', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Africa/Cairo',
      })
    : '';
  const itemName = (item) => item.nameAr || item.name || item.nameEn || '—';
  const phone = shippingAddress?.phone || '';
  const addrParts = shippingAddress
    ? [
        shippingAddress.addressLine,
        shippingAddress.isOther ? '' : shippingAddress.districtName,
        shippingAddress.governorateName,
      ].filter(Boolean)
    : [];
  const addr = addrParts.map(safe).join('، ');

  // Discount lines: coupon / offers / points (one combined line on orders without the split).
  const discounts = [];
  const couponTag = couponCode
    ? ` <span dir="ltr" style="display:inline-block;padding:1px 7px;border-radius:6px;background:${C.tint};color:${C.accent};font-size:11px;font-weight:700;">${safe(couponCode)}</span>`
    : '';
  if (couponDiscountAmount != null || promotionDiscountAmount != null) {
    if (Number(couponDiscountAmount) > 0) discounts.push([`خصم الكوبون${couponTag}`, couponDiscountAmount]);
    if (Number(promotionDiscountAmount) > 0) discounts.push(['خصم العروض', promotionDiscountAmount]);
  } else if (Number(discountAmount) > 0) {
    discounts.push([couponCode ? `خصم الكوبون${couponTag}` : 'الخصم', discountAmount]);
  }
  if (Number(storeCreditApplied) > 0) discounts.push(['خصم النقاط (رصيد المتجر)', storeCreditApplied]);

  const logo = logoUrl
    ? `<img src="${safe(logoUrl)}" alt="Oxxila" width="132" height="32" border="0"
          style="display:block;width:132px;height:32px;border:0;outline:none;text-decoration:none;" />`
    : `<span style="font-family:Georgia,serif;font-size:26px;font-weight:700;color:${C.accent};" dir="ltr">Oxxila</span>`;

  const itemRows = items
    .map((item, index) => {
      const qty = Number(item.quantity) || 1;
      const unit = Number(item.price) || 0;
      const name = itemName(item);
      const src = emailImageUrl(item.image, 112);
      const img = src
        ? `<img src="${safe(src)}" alt="${safe(name)}" width="56" height="56" border="0"
              style="display:block;width:56px;height:56px;border:1px solid ${C.border};border-radius:10px;background:${C.card};font-size:10px;color:${C.textSoft};" />`
        : `<table role="presentation" width="56" cellspacing="0" cellpadding="0" border="0"><tr><td width="56" height="56" style="width:56px;height:56px;background:${C.tint};border-radius:10px;font-size:0;line-height:0;">&nbsp;</td></tr></table>`;
      const divider = index < items.length - 1 ? `border-bottom:1px solid ${C.border};` : '';

      return `
        <tr>
          <td width="56" valign="middle" style="width:56px;padding:12px 0 12px 12px;${divider}">${img}</td>
          ${td(
            `<p dir="rtl" style="margin:0 0 6px;font-size:14px;font-weight:600;color:${C.textStrong};line-height:1.5;text-align:right;">${safe(name)}</p>
             <p dir="rtl" style="margin:0;font-size:12px;color:${C.textSoft};text-align:right;">
               <span dir="ltr" style="display:inline-block;padding:1px 8px;border-radius:999px;background:${C.tint};color:${C.accent};font-weight:700;">×${qty}</span>
               &nbsp;${money(unit)} للقطعة
             </p>`,
            `padding:12px 0;vertical-align:middle;${divider}`,
            'valign="middle"'
          )}
          ${tdLeft(
            `<span style="font-size:14px;font-weight:700;color:${C.textStrong};">${money(unit * qty)}</span>`,
            `padding:12px 12px 12px 0;vertical-align:middle;${divider}`,
            'width="110" valign="middle"'
          )}
        </tr>`;
    })
    .join('');

  const summaryRow = (label, value, color = C.textStrong) => `
    <tr>
      ${td(label, `padding:5px 0;font-size:14px;color:${C.textSoft};`)}
      ${tdLeft(value, `padding:5px 0;font-size:14px;color:${color};font-weight:600;`)}
    </tr>`;

  /** One "label | value" line of the customer card. */
  const infoRow = (label, valueHtml, last = false) => `
    <tr>
      ${td(label, `padding:11px 16px;font-size:12px;color:${C.textSoft};width:110px;${last ? '' : `border-bottom:1px solid ${C.border};`}`, 'width="110" valign="top"')}
      ${td(valueHtml, `padding:11px 16px;font-size:14px;color:${C.textStrong};font-weight:600;line-height:1.6;${last ? '' : `border-bottom:1px solid ${C.border};`}`, 'valign="top"')}
    </tr>`;

  const phoneHtml = phone
    ? `<a href="tel:${safe(phone)}" dir="ltr" style="color:${C.textStrong};text-decoration:none;font-size:16px;font-weight:700;letter-spacing:0.5px;">${safe(phone)}</a>`
    : `<span style="color:${C.textSoft};font-weight:400;">غير مسجّل</span>`;
  const emailHtml = customerEmail
    ? `<a href="mailto:${safe(customerEmail)}" dir="ltr" style="color:${C.accent};text-decoration:none;font-weight:500;">${safe(customerEmail)}</a>`
    : `<span style="color:${C.textSoft};font-weight:400;">—</span>`;

  const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="light" />
    <meta name="supported-color-schemes" content="light" />
    <title>طلب جديد ${safe(orderNo)} — أوكسيلا</title>
    <style>
      @media only screen and (max-width: 520px) {
        .px { padding-left: 16px !important; padding-right: 16px !important; }
        .total { font-size: 24px !important; }
      }
    </style>
  </head>
  <body dir="rtl" style="margin:0;padding:0;background:${C.page};font-family:${FONT};color:${C.text};">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">
      طلب جديد ${safe(orderNo)} من ${safe(customerName || 'عميل')}${phone ? ` (${safe(phone)})` : ''} — ${moneyText(totalPrice)} · ${itemCount} منتج
    </div>

    <table role="presentation" dir="rtl" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${C.page};">
      <tr>
        <td align="center" style="padding:28px 10px 36px;">

          <table role="presentation" dir="rtl" width="600" cellspacing="0" cellpadding="0" border="0" style="width:600px;max-width:600px;">
            <!-- Header -->
            <tr>
              <td style="padding:0 6px 18px;">
                <table role="presentation" dir="rtl" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td align="right" style="text-align:right;vertical-align:middle;">${logo}</td>
                    ${tdLeft(`<span style="display:inline-block;padding:5px 12px;border-radius:999px;background:${C.card};border:1px solid ${C.border};color:${C.textSoft};font-size:12px;">لوحة التحكم · الطلبات</span>`, 'vertical-align:middle;')}
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Card -->
            <tr>
              <td style="background:${C.card};border:1px solid ${C.border};border-radius:20px;">
                <table role="presentation" dir="rtl" width="100%" cellspacing="0" cellpadding="0" border="0">

                  <!-- Hero -->
                  <tr>
                    <td class="px" align="center" style="padding:30px 32px 0;text-align:center;font-family:${FONT};">
                      ${
                        markUrl
                          ? `<img src="${safe(markUrl)}" alt="" width="40" height="41" border="0" style="display:inline-block;width:40px;height:41px;border:0;" />`
                          : ''
                      }
                      <p style="margin:12px 0 8px;">
                        <span style="display:inline-block;padding:4px 12px;border-radius:999px;background:${C.tint};color:${C.accent};font-size:12px;font-weight:700;">طلب جديد</span>
                        ${createdByAdmin ? `&nbsp;<span style="display:inline-block;padding:4px 12px;border-radius:999px;background:${C.muted};color:${C.textSoft};font-size:12px;font-weight:600;">أضافه فريق الإدارة · B2B</span>` : ''}
                      </p>
                      <h1 style="margin:0 0 4px;font-size:24px;font-weight:700;color:${C.textStrong};line-height:1.4;">
                        وصل طلب جديد <span dir="ltr" style="color:${C.accent};">${safe(orderNo)}</span>
                      </h1>
                      <p style="margin:0;font-size:13px;color:${C.textSoft};">${safe(dateStr)}</p>
                    </td>
                  </tr>

                  <!-- Total -->
                  <tr>
                    <td class="px" style="padding:22px 32px 0;">
                      <table role="presentation" dir="rtl" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${C.tint};border-radius:16px;">
                        <tr>
                          ${td(
                            `<p style="margin:0 0 2px;font-size:13px;color:${C.textSoft};">إجمالي الطلب</p>
                             <p class="total" style="margin:0;font-size:28px;font-weight:700;color:${C.textStrong};line-height:1.25;">${money(totalPrice)}</p>`,
                            'padding:18px 20px;vertical-align:middle;'
                          )}
                          ${tdLeft(
                            `<p style="margin:0 0 6px;">${pill(payment)}</p>
                             <p style="margin:0;font-size:13px;color:${C.text};">${itemCount} ${itemCount === 1 ? 'منتج' : 'منتجات'}</p>`,
                            'padding:18px 20px;vertical-align:middle;'
                          )}
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <!-- Primary action -->
                  <tr>
                    <td class="px" style="padding:18px 32px 0;">
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                        <tr>
                          <td align="center" bgcolor="${C.accent}" style="border-radius:12px;background:${C.accent};text-align:center;">
                            <a href="${safe(adminOrderUrl)}" style="display:block;padding:15px 20px;color:#ffffff;text-decoration:none;border-radius:12px;font-family:${FONT};font-weight:700;font-size:15px;">
                              فتح الطلب في لوحة التحكم
                            </a>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <!-- Customer + delivery -->
                  <tr>
                    <td class="px" style="padding:26px 32px 0;">
                      ${sectionLabel('بيانات العميل والتوصيل')}
                      <table role="presentation" dir="rtl" width="100%" cellspacing="0" cellpadding="0" border="0"
                        style="background:${C.muted};border:1px solid ${C.border};border-radius:14px;">
                        ${infoRow('العميل', safe(customerName || '—'))}
                        ${infoRow('رقم الموبايل', phoneHtml)}
                        ${infoRow('البريد', emailHtml)}
                        ${infoRow('عنوان التوصيل', addr || '—')}
                        ${infoRow('الدفع', safe(paymentMethod === 'card' ? 'بطاقة' : 'الدفع عند الاستلام'), true)}
                      </table>
                    </td>
                  </tr>

                  <!-- Items -->
                  <tr>
                    <td class="px" style="padding:26px 32px 0;">
                      ${sectionLabel(`المنتجات <span style="color:${C.accentSoft};">(${itemCount})</span>`)}
                      <table role="presentation" dir="rtl" width="100%" cellspacing="0" cellpadding="0" border="0"
                        style="border:1px solid ${C.border};border-radius:14px;">
                        <tr>
                          <td style="padding:0 14px;">
                            <table role="presentation" dir="rtl" width="100%" cellspacing="0" cellpadding="0" border="0">
                              ${itemRows}
                            </table>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <!-- Summary -->
                  <tr>
                    <td class="px" style="padding:14px 32px 0;">
                      <table role="presentation" dir="rtl" width="100%" cellspacing="0" cellpadding="0" border="0"
                        style="background:${C.muted};border-radius:14px;">
                        <tr>
                          <td style="padding:12px 16px;">
                            <table role="presentation" dir="rtl" width="100%" cellspacing="0" cellpadding="0" border="0">
                              ${summaryRow('المجموع الفرعي', money(subtotal))}
                              ${discounts.map(([label, value]) => summaryRow(label, moneyOff(value), C.success)).join('')}
                              ${summaryRow('الشحن', Number(shippingPrice) > 0 ? money(shippingPrice) : 'مجاني', Number(shippingPrice) > 0 ? C.textStrong : C.success)}
                              <tr>
                                <td colspan="2" style="padding:6px 0 0;border-bottom:1px dashed ${C.accentSoft};font-size:0;line-height:0;">&nbsp;</td>
                              </tr>
                              <tr>
                                ${td('الإجمالي', `padding:10px 0 2px;font-size:15px;font-weight:700;color:${C.textStrong};`)}
                                ${tdLeft(money(totalPrice), `padding:10px 0 2px;font-size:18px;font-weight:700;color:${C.accent};`)}
                              </tr>
                            </table>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>

                  <!-- Fallback link -->
                  <tr>
                    <td class="px" align="right" dir="rtl" style="padding:20px 32px 28px;text-align:right;font-family:${FONT};">
                      <p style="margin:0 0 4px;font-size:12px;color:${C.textSoft};">لو الزرار مش شغال، افتح الرابط ده:</p>
                      <p style="margin:0;word-break:break-all;font-size:12px;" dir="ltr">
                        <a href="${safe(adminOrderUrl)}" style="color:${C.accent};text-decoration:underline;">${safe(adminOrderUrl)}</a>
                      </p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Footer -->
            <tr>
              <td align="center" style="padding:22px 20px 0;text-align:center;font-family:${FONT};">
                <p style="margin:0 0 6px;font-size:12px;line-height:1.7;color:${C.textSoft};">
                  إشعار تلقائي من متجر أوكسيلا لفريق متابعة الطلبات.
                </p>
                <p style="margin:0;font-size:11px;color:${C.accentSoft};" dir="ltr">&copy; ${new Date().getFullYear()} Oxxila</p>
              </td>
            </tr>
          </table>

        </td>
      </tr>
    </table>
  </body>
</html>
`;

  const text = [
    `طلب جديد ${orderNo}`,
    dateStr,
    `العميل: ${customerName || '—'}`,
    `الموبايل: ${phone || 'غير مسجّل'}`,
    customerEmail ? `البريد: ${customerEmail}` : '',
    addrParts.length ? `العنوان: ${addrParts.join('، ')}` : '',
    `الإجمالي: ${moneyText(totalPrice)} (${payment.label})`,
    '',
    ...items.map((item) => `- ${itemName(item)} ×${Number(item.quantity) || 1} — ${moneyText((Number(item.price) || 0) * (Number(item.quantity) || 1))}`),
    '',
    `فتح الطلب: ${adminOrderUrl}`,
  ]
    .filter((line, i, all) => line !== '' || all[i - 1] !== '')
    .join('\n');

  return {
    subject: `طلب جديد ${orderNo} — ${moneyText(totalPrice)} — ${customerName || 'عميل'}${phone ? ` — ${phone}` : ''}`,
    html,
    text,
  };
};

export default adminNewOrderTemplate;
