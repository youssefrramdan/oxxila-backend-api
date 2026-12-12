// src/utils/emailTemplates/adminNewOrderTemplate.js

/**
 * HTML for the "new order" email sent to the orders team (inline CSS + tables for email clients).
 * Arabic, right-to-left, in the storefront's light theme (Figma tokens in Oxxila/src/styles/tokens.css):
 * lavender page, white cards, #5d5a88 text, #7b65fb brand purple, IBM Plex Sans Arabic.
 * The main button opens the order straight in the admin dashboard.
 */

/** Storefront light-theme tokens, copied by value (email clients have no CSS variables). */
const C = {
  page: '#f5f6ff', // --background
  card: '#ffffff', // --card-background
  muted: '#f7f7fb', // --surface-subtle
  tint: '#f0edff', // --input-background
  lavender: '#e8e4f0', // --surface-muted
  border: '#ebe8f5',
  text: '#5d5a88', // --primary-text
  textStrong: '#3f3c6b',
  textSoft: '#9491b8', // --secondary-text
  accent: '#7b65fb', // --primary-button / --accent
  accentSoft: '#c0b5de', // --accent-muted
  success: '#24a148', // --support-success
  successBg: '#e6f4ea',
  warning: '#8a6a00', // --support-warning, darkened for text contrast
  warningBg: '#fdf6d8',
};

const FONT = "'IBM Plex Sans Arabic','Segoe UI',Tahoma,Arial,sans-serif";

const safe = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const money = (n) => {
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  return `${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ج.م`;
};

const paymentInfo = (method, status) => {
  if (status === 'paid') {
    return { label: method === 'card' ? 'مدفوع بالبطاقة' : 'مدفوع', color: C.success, bg: C.successBg };
  }
  if (method === 'cod') return { label: 'الدفع عند الاستلام', color: C.warning, bg: C.warningBg };
  return { label: 'في انتظار الدفع', color: C.warning, bg: C.warningBg };
};

const pill = ({ label, color, bg }) =>
  `<span style="display:inline-block;padding:6px 14px;border-radius:999px;background:${bg};color:${color};font-size:12px;font-weight:600;line-height:1.3;">${safe(label)}</span>`;

const sectionLabel = (text) =>
  `<p style="margin:0 0 10px;font-size:13px;font-weight:600;color:${C.textSoft};">${text}</p>`;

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
  storeCreditApplied = 0,
  totalPrice,
  couponCode,
  paymentMethod,
  paymentStatus,
  shippingAddress,
  createdAt,
  createdByAdmin = false,
} = {}) => {
  const shortId = String(orderId || '').slice(-8).toUpperCase();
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
    ? [shippingAddress.addressLine, shippingAddress.districtName, shippingAddress.governorateName].filter(Boolean)
    : [];
  const addr = addrParts.map(safe).join('، ');

  const logo = logoUrl
    ? `<img src="${safe(logoUrl)}" alt="Oxxila" width="132" height="32"
          style="display:block;width:132px;height:auto;border:0;outline:none;text-decoration:none;" />`
    : `<span style="font-family:Georgia,serif;font-size:26px;font-weight:700;color:${C.accent};" dir="ltr">Oxxila</span>`;

  const itemRows = items
    .map((item, index) => {
      const qty = Number(item.quantity) || 1;
      const unit = Number(item.price) || 0;
      const img = item.image
        ? `<img src="${safe(item.image)}" alt="" width="56" height="56"
              style="display:block;width:56px;height:56px;object-fit:cover;border-radius:12px;background:${C.muted};border:1px solid ${C.border};" />`
        : `<div style="width:56px;height:56px;border-radius:12px;background:${C.tint};"></div>`;
      const divider = index < items.length - 1 ? `border-bottom:1px solid ${C.border};` : '';

      return `
        <tr>
          <td style="padding:14px 0;${divider}">
            <table role="presentation" cellspacing="0" cellpadding="0" width="100%">
              <tr>
                <td width="68" style="vertical-align:middle;">${img}</td>
                <td style="vertical-align:middle;padding:0 4px;">
                  <p style="margin:0 0 6px;font-size:14px;font-weight:600;color:${C.textStrong};line-height:1.45;">${safe(itemName(item))}</p>
                  <p style="margin:0;font-size:12px;color:${C.textSoft};">
                    <span style="display:inline-block;padding:2px 9px;border-radius:999px;background:${C.tint};color:${C.accent};font-weight:700;" dir="ltr">×${qty}</span>
                    &nbsp;${money(unit)} للقطعة
                  </p>
                </td>
                <td align="left" style="vertical-align:middle;white-space:nowrap;padding-right:12px;">
                  <p style="margin:0;font-size:14px;font-weight:700;color:${C.textStrong};">${money(unit * qty)}</p>
                </td>
              </tr>
            </table>
          </td>
        </tr>`;
    })
    .join('');

  const summaryRow = (label, value, color = C.text) => `
    <tr>
      <td style="padding:5px 0;font-size:14px;color:${C.textSoft};">${label}</td>
      <td align="left" style="padding:5px 0;font-size:14px;color:${color};white-space:nowrap;">${value}</td>
    </tr>`;

  const infoCell = (label, valueHtml) => `
    <td width="50%" style="padding:16px 18px;vertical-align:top;">
      <p style="margin:0 0 6px;font-size:12px;color:${C.textSoft};">${label}</p>
      ${valueHtml}
    </td>`;

  const html = `
<!DOCTYPE html>
<html lang="ar" dir="rtl">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="light" />
    <meta name="supported-color-schemes" content="light" />
    <title>طلب جديد #${safe(shortId)} — أوكسيلا</title>
    <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap" rel="stylesheet" />
    <style>
      @media only screen and (max-width: 520px) {
        .px { padding-left: 20px !important; padding-right: 20px !important; }
        .stack { display: block !important; width: 100% !important; }
        .total { font-size: 26px !important; }
        .stack-end { text-align: right !important; padding-top: 0 !important; }
      }
    </style>
  </head>
  <body dir="rtl" style="margin:0;padding:0;background:${C.page};font-family:${FONT};color:${C.text};-webkit-font-smoothing:antialiased;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">
      طلب جديد #${safe(shortId)} من ${safe(customerName || 'عميل')} — ${money(totalPrice)} · ${itemCount} منتج · ${safe(payment.label)}
    </div>

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${C.page};padding:32px 12px 40px;">
      <tr>
        <td align="center">

          <!-- Header -->
          <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;">
            <tr>
              <td style="padding:0 8px 22px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                  <tr>
                    <td style="vertical-align:middle;">${logo}</td>
                    <td align="left" style="vertical-align:middle;">
                      <span style="display:inline-block;padding:6px 14px;border-radius:999px;background:${C.card};border:1px solid ${C.border};color:${C.textSoft};font-size:12px;">لوحة التحكم · الطلبات</span>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>

          <!-- Card -->
          <table role="presentation" width="600" cellspacing="0" cellpadding="0"
            style="max-width:600px;width:100%;background:${C.card};border:1px solid ${C.border};border-radius:24px;box-shadow:0 18px 40px -24px rgba(93,90,136,0.35);">

            <!-- Hero -->
            <tr>
              <td class="px" align="center" style="padding:36px 36px 4px;">
                <table role="presentation" cellspacing="0" cellpadding="0">
                  <tr>
                    <td align="center" valign="middle" width="76" height="76"
                      style="width:76px;height:76px;border-radius:999px;background:${C.tint};text-align:center;">
                      ${
                        markUrl
                          ? `<img src="${safe(markUrl)}" alt="" width="36" height="37" style="display:inline-block;width:36px;height:auto;border:0;vertical-align:middle;" />`
                          : `<span style="font-size:30px;line-height:76px;color:${C.accent};">&#10003;</span>`
                      }
                    </td>
                  </tr>
                </table>
                <p style="margin:18px 0 8px;">
                  <span style="display:inline-block;padding:5px 14px;border-radius:999px;background:${C.tint};color:${C.accent};font-size:12px;font-weight:700;">طلب جديد</span>
                  ${createdByAdmin ? `&nbsp;<span style="display:inline-block;padding:5px 14px;border-radius:999px;background:${C.muted};color:${C.textSoft};font-size:12px;font-weight:600;">أضافه فريق الإدارة · B2B</span>` : ''}
                </p>
                <h1 style="margin:0 0 6px;font-size:26px;font-weight:600;color:${C.textStrong};line-height:1.4;">
                  وصل طلب جديد <span dir="ltr" style="color:${C.accent};">#${safe(shortId)}</span>
                </h1>
                <p style="margin:0;font-size:13px;color:${C.textSoft};">${safe(dateStr)}</p>
              </td>
            </tr>

            <!-- Total -->
            <tr>
              <td class="px" style="padding:24px 36px 0;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0"
                  style="background:${C.tint};border-radius:18px;">
                  <tr>
                    <td class="stack" style="padding:20px 22px;vertical-align:middle;">
                      <p style="margin:0 0 4px;font-size:13px;color:${C.textSoft};">إجمالي الطلب</p>
                      <p class="total" style="margin:0;font-size:30px;font-weight:700;color:${C.textStrong};line-height:1.2;">${money(totalPrice)}</p>
                    </td>
                    <td class="stack stack-end" align="left" style="padding:20px 22px;vertical-align:middle;">
                      <p style="margin:0 0 8px;">${pill(payment)}</p>
                      <p style="margin:0;font-size:13px;color:${C.text};">${itemCount} ${itemCount === 1 ? 'منتج' : 'منتجات'}</p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Primary action -->
            <tr>
              <td class="px" style="padding:20px 36px 4px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                  <tr>
                    <td align="center" style="border-radius:14px;background:${C.accent};">
                      <a href="${safe(adminOrderUrl)}"
                        style="display:block;padding:16px 24px;color:#ffffff;text-decoration:none;border-radius:14px;font-family:${FONT};font-weight:600;font-size:15px;">
                        فتح الطلب في لوحة التحكم &nbsp;&larr;
                      </a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Customer + shipping -->
            <tr>
              <td class="px" style="padding:28px 36px 0;">
                ${sectionLabel('بيانات العميل والتوصيل')}
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0"
                  style="background:${C.muted};border:1px solid ${C.border};border-radius:16px;">
                  <tr>
                    ${infoCell(
                      'العميل',
                      `<p style="margin:0;font-size:15px;font-weight:600;color:${C.textStrong};">${safe(customerName || '—')}</p>
                       ${customerEmail ? `<p style="margin:4px 0 0;font-size:12px;" dir="ltr"><a href="mailto:${safe(customerEmail)}" style="color:${C.accent};text-decoration:none;">${safe(customerEmail)}</a></p>` : ''}`,
                    )}
                    ${infoCell(
                      'رقم الموبايل',
                      phone
                        ? `<p style="margin:0;font-size:15px;font-weight:600;" dir="ltr"><a href="tel:${safe(phone)}" style="color:${C.textStrong};text-decoration:none;">${safe(phone)}</a></p>`
                        : `<p style="margin:0;font-size:15px;color:${C.textSoft};">—</p>`,
                    )}
                  </tr>
                  ${
                    addr
                      ? `<tr>
                    <td colspan="2" style="padding:0 18px;"><div style="height:1px;background:${C.border};font-size:0;line-height:0;">&nbsp;</div></td>
                  </tr>
                  <tr>
                    <td colspan="2" style="padding:16px 18px;">
                      <p style="margin:0 0 6px;font-size:12px;color:${C.textSoft};">عنوان التوصيل</p>
                      <p style="margin:0;font-size:14px;line-height:1.7;color:${C.textStrong};">${addr}</p>
                    </td>
                  </tr>`
                      : ''
                  }
                </table>
              </td>
            </tr>

            <!-- Items -->
            <tr>
              <td class="px" style="padding:28px 36px 0;">
                ${sectionLabel(`المنتجات <span style="color:${C.accentSoft};">(${itemCount})</span>`)}
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0"
                  style="border:1px solid ${C.border};border-radius:16px;">
                  <tr>
                    <td style="padding:0 18px;">
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                        ${itemRows}
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Summary -->
            <tr>
              <td class="px" style="padding:16px 36px 0;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0"
                  style="background:${C.muted};border-radius:16px;">
                  <tr>
                    <td style="padding:14px 18px;">
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                        ${summaryRow('المجموع الفرعي', money(subtotal))}
                        ${summaryRow('الشحن', Number(shippingPrice) > 0 ? money(shippingPrice) : 'مجاني', Number(shippingPrice) > 0 ? C.text : C.success)}
                        ${Number(discountAmount) > 0 ? summaryRow(`الخصم${couponCode ? ` <span dir="ltr" style="display:inline-block;padding:1px 8px;border-radius:6px;background:${C.tint};color:${C.accent};font-size:12px;font-weight:600;">${safe(couponCode)}</span>` : ''}`, `−${money(discountAmount)}`, C.success) : ''}
                        ${Number(storeCreditApplied) > 0 ? summaryRow('رصيد المتجر', `−${money(storeCreditApplied)}`, C.success) : ''}
                        <tr>
                          <td colspan="2" style="padding-top:8px;border-top:1px dashed ${C.accentSoft};font-size:0;line-height:0;">&nbsp;</td>
                        </tr>
                        <tr>
                          <td style="padding:2px 0;font-size:15px;font-weight:700;color:${C.textStrong};">الإجمالي</td>
                          <td align="left" style="padding:2px 0;font-size:17px;font-weight:700;color:${C.accent};white-space:nowrap;">${money(totalPrice)}</td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Fallback link -->
            <tr>
              <td class="px" style="padding:22px 36px 32px;">
                <p style="margin:0 0 4px;font-size:12px;color:${C.textSoft};">لو الزرار مش شغال، افتح الرابط ده:</p>
                <p style="margin:0;word-break:break-all;font-size:12px;" dir="ltr">
                  <a href="${safe(adminOrderUrl)}" style="color:${C.accent};text-decoration:underline;">${safe(adminOrderUrl)}</a>
                </p>
              </td>
            </tr>
          </table>

          <!-- Footer -->
          <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;">
            <tr>
              <td style="padding:24px 24px 0;text-align:center;">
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
    `طلب جديد #${shortId}`,
    dateStr,
    `العميل: ${customerName || '—'}${phone ? ` — ${phone}` : ''}`,
    addrParts.length ? `العنوان: ${addrParts.join('، ')}` : '',
    `الإجمالي: ${money(totalPrice)} (${payment.label})`,
    '',
    ...items.map((item) => `- ${itemName(item)} ×${Number(item.quantity) || 1}`),
    '',
    `فتح الطلب: ${adminOrderUrl}`,
  ].join('\n');

  return {
    subject: `طلب جديد #${shortId} — ${money(totalPrice)} — ${customerName || 'عميل'}`,
    html,
    text,
  };
};

export default adminNewOrderTemplate;
