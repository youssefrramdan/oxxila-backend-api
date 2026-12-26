// src/services/partners/excel.js
//
// Styled .xlsx for the partners report: summary, ranking, orders, challenges, withdrawals.
// Right-to-left sheets, brand header, EGP and % formats, totals row, frozen header.
import ExcelJS from 'exceljs';

const BRAND = 'FF7B65FB';
const INK = 'FF2E2B55';
const SOFT = 'FFF1EDFF';
const ZEBRA = 'FFF8F7FF';
const EGP = '#,##0.00 "ج.م"';
const PCT = '0.0"%"';
const DATE = 'yyyy-mm-dd hh:mm';

const STATUS = {
  pending: 'معلّقة',
  holding: 'فترة المرتجعات',
  available: 'متاحة',
  reversed: 'اتلغت',
  requested: 'مطلوبة',
  approved: 'اتوافق عليه',
  paid: 'اتحوّل',
  rejected: 'اترفض',
  confirmed: 'اتصرفت',
  cancelled: 'اتلغت',
};
const REWARD = { cash: 'فلوس', boost: 'زيادة عمولة %', points: 'نقاط' };
const METHOD = { wallet: 'محفظة', instapay: 'إنستاباي', bank: 'بنك' };

export const addSheet = (wb, name, title, subtitle, columns, rows, { totals } = {}) => {
  const ws = wb.addWorksheet(name, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 3 }] });
  ws.columns = columns.map((c) => ({ key: c.key, width: c.width ?? 16 }));
  const last = columns.length;

  ws.mergeCells(1, 1, 1, last);
  const t = ws.getCell(1, 1);
  t.value = title;
  t.font = { bold: true, size: 15, color: { argb: 'FFFFFFFF' } };
  t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND } };
  t.alignment = { vertical: 'middle', horizontal: 'right', indent: 1 };
  ws.getRow(1).height = 30;

  ws.mergeCells(2, 1, 2, last);
  const st = ws.getCell(2, 1);
  st.value = subtitle;
  st.font = { size: 10, color: { argb: 'FF5D5A88' } };
  st.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SOFT } };
  st.alignment = { horizontal: 'right', indent: 1 };

  const head = ws.getRow(3);
  columns.forEach((c, i) => {
    const cell = head.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: INK } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE4DCFF' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = { bottom: { style: 'thin', color: { argb: BRAND } } };
  });
  head.height = 24;

  rows.forEach((row, idx) => {
    const r = ws.addRow(columns.map((c) => row[c.key]));
    columns.forEach((c, i) => {
      const cell = r.getCell(i + 1);
      if (c.fmt) cell.numFmt = c.fmt;
      cell.alignment = { horizontal: c.fmt || typeof row[c.key] === 'number' ? 'center' : 'right', vertical: 'middle' };
      if (idx % 2) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ZEBRA } };
    });
  });

  if (totals && rows.length) {
    const first = 4;
    const lastRow = 3 + rows.length;
    const r = ws.addRow(
      columns.map((c, i) => {
        if (i === 0) return 'الإجمالي';
        if (!totals.includes(c.key)) return null;
        const col = ws.getColumn(i + 1).letter;
        return { formula: `SUM(${col}${first}:${col}${lastRow})` };
      })
    );
    r.eachCell((cell, n) => {
      cell.font = { bold: true, color: { argb: INK } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SOFT } };
      cell.border = { top: { style: 'thin', color: { argb: BRAND } } };
      const fmt = columns[n - 1]?.fmt;
      if (fmt) cell.numFmt = fmt;
      cell.alignment = { horizontal: n === 1 ? 'right' : 'center' };
    });
  }
  if (rows.length) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: last } };
  return ws;
};

const MISSING = 'غير مكتمل';
/** A total with something missing would read as the whole amount. */
const known = (value, complete) => (complete ? value : MISSING);

/** What each partner left the store. A cost that is not known reads «غير مكتمل», never zero. */
const addProfitSheet = (wb, report, { who, period }) => {
  const rows = report.ranking.filter((r) => r.profit && (r.profit.sales || r.profit.paid || !r.profit.complete)).sort((a, b) => (b.profit.net ?? -Infinity) - (a.profit.net ?? -Infinity));
  const line = (name, p) => ({ ...p, name, goods: known(p.goods, !p.partial.goods), shipping: known(p.shipping, !p.partial.shipping), free: known(p.free, !p.partial.free), points: known(p.points, !p.partial.points), net: known(p.net, p.complete), roi: p.roi });
  const { missing } = report.profit;
  const note = [missing.products.length && `ناقص تكلفة: ${missing.products.map((p) => p.nameAr || p.nameEn).join('، ')}`, missing.shipping && `${missing.shipping} طلب من غير سعر توصيل`].filter(Boolean).join(' · ');
  addSheet(
    wb,
    'صافي الربح',
    'صافي الربح من مبيعات الشركاء',
    `${who} · ${period}${note ? ` · ${note}` : ''}`,
    [
      { key: 'name', header: 'الشريك', width: 24 },
      { key: 'sales', header: 'صافي المبيعات', width: 16, fmt: EGP },
      { key: 'goods', header: 'تكلفة البضاعة', width: 16, fmt: EGP },
      { key: 'commission', header: 'العمولات', width: 14, fmt: EGP },
      { key: 'rewards', header: 'المكافآت', width: 14, fmt: EGP },
      { key: 'points', header: 'تكلفة النقاط', width: 14, fmt: EGP },
      { key: 'free', header: 'منتجات مجانية', width: 14, fmt: EGP },
      { key: 'shipping', header: 'شحن على المتجر', width: 14, fmt: EGP },
      { key: 'net', header: 'صافي الربح', width: 16, fmt: EGP },
      { key: 'roi', header: 'العائد ROI', width: 12, fmt: PCT },
    ],
    [...rows.map((r) => line(r.name, r.profit)), ...(rows.length > 1 ? [line('الإجمالي', report.profit)] : [])]
  );
};

const STANDING = { pending: 'لسه ماتسلمتش', holding: 'اتسلمت وفي فترة المرتجعات', available: 'خلصت (محققة)', reversed: 'اتلغت أو رجعت' };

/** What is final next to what is still expected, then the orders behind each. */
const addExpectedSheet = (wb, report, { who, period }) => {
  const { realised, expected } = report.profit;
  const lines = [['صافي المبيعات', 'sales'], ['تكلفة البضاعة', 'goods'], ['العمولات', 'commission'], ['المكافآت', 'rewards'], ['تكلفة النقاط', 'points'], ['منتجات مجانية', 'free'], ['شحن على المتجر', 'shipping'], ['صافي الربح', 'net']];
  const value = (p, key) => known(p[key], key === 'net' ? p.complete : !p.partial[key]);
  addSheet(
    wb,
    'المحقق والمتوقع',
    'الربح المحقق والربح المتوقع',
    `${who} · ${period} · المحقق: طلبات اتسلمت وفترة مرتجعاتها خلصت. المتوقع: باقي الطلبات اللي ماتلغتش`,
    [
      { key: 'label', header: 'البند', width: 28 },
      { key: 'realised', header: 'محقق', width: 18, fmt: EGP },
      { key: 'expected', header: 'متوقع', width: 18, fmt: EGP },
      { key: 'total', header: 'الإجمالي', width: 18, fmt: EGP },
    ],
    lines.map(([label, key]) => ({ label, realised: value(realised, key), expected: value(expected, key), total: value(report.profit, key) }))
  );
  addSheet(
    wb,
    'حالات الطلبات',
    'طلبات الشركاء حسب حالتها',
    `${who} · ${period}`,
    [
      { key: 'label', header: 'الحالة', width: 30 },
      { key: 'orders', header: 'طلبات', width: 12 },
      { key: 'sales', header: 'صافي المبيعات', width: 18, fmt: EGP },
      { key: 'commission', header: 'العمولة', width: 16, fmt: EGP },
    ],
    report.standing.map((s) => ({ ...s, label: STANDING[s.state] }))
  );
};

const CAMPAIGN = { content: 'محتوى', sales: 'مبيعات', boost: 'زيادة عمولة' };

const addCampaignsSheet = (wb, report, { period }) => {
  const costs = Boolean(report.profit);
  addSheet(
    wb,
    'الحملات',
    'الحملات والعائد منها',
    `الحملات اللي كانت شغالة في ${period} · الأرقام من أول الحملة لحد النهارده`,
    [
      { key: 'title', header: 'الحملة', width: 30 },
      { key: 'kind', header: 'النوع', width: 14 },
      { key: 'partners', header: 'شركاء', width: 10 },
      { key: 'posts', header: 'محتوى', width: 10 },
      { key: 'orders', header: 'طلبات', width: 10 },
      { key: 'sales', header: 'المبيعات', width: 16, fmt: EGP },
      { key: 'cash', header: 'فلوس الحملة', width: 16, fmt: EGP },
      ...(costs
        ? [
            { key: 'free', header: 'منتجات مجانية', width: 16, fmt: EGP },
            { key: 'net', header: 'صافي الربح', width: 16, fmt: EGP },
            { key: 'roi', header: 'العائد ROI', width: 12, fmt: PCT },
          ]
        : []),
    ],
    report.campaigns.map((c) => ({ ...c, title: c.titleAr || c.titleEn, kind: CAMPAIGN[c.kind] ?? c.kind, ...(costs ? { free: known(c.free, c.complete), net: known(c.net, c.complete) } : {}) }))
  );
};

export const buildPartnersWorkbook = async (report, { single = null } = {}) => {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Oxxila';
  wb.created = new Date();
  const period = `الفترة: ${report.period.start} → ${report.period.end}${report.demo ? ' · بيانات تجريبية' : ''}`;
  const who = single ? `الشريك: ${single.name} (${single.code ?? ''})` : `كل الشركاء (${report.totals.partners})`;

  // Summary
  const summary = [
    ['عدد الشركاء', report.totals.partners, null],
    ['طلبات بأكواد الشركاء', report.totals.orders, null],
    ['مبيعات الشركاء (بعد الخصم، من غير الشحن)', report.totals.sales, EGP],
    ['مبيعات المتجر كله', report.store.sales, EGP],
    ['نسبة الشركاء من المبيعات', report.totals.share, PCT],
    ['عمولات الطلبات', report.totals.commission, EGP],
    ['جوايز التحديات', report.totals.challenges, EGP],
    ['مكافآت الحملات', report.totals.campaigns, EGP],
    ['إجمالي المستحق', report.totals.total, EGP],
    ['اتحوّل فعلًا', report.totals.paid, EGP],
  ];
  if (single) {
    summary.unshift(['نسبة العمولة', single.rate, PCT], ['عملاء مختلفين', single.customers, null]);
  }
  addSheet(
    wb,
    'الملخص',
    'تقرير الشركاء المعتمدين',
    `${who} · ${period}`,
    [
      { key: 'label', header: 'البند', width: 42 },
      { key: 'value', header: 'القيمة', width: 22 },
    ],
    summary.map(([label, value]) => ({ label, value }))
  ).eachRow((row, n) => {
    if (n > 3) {
      const fmt = summary[n - 4]?.[2];
      if (fmt) row.getCell(2).numFmt = fmt;
      row.getCell(2).font = { bold: true, color: { argb: INK } };
    }
  });

  if (!single) {
    addSheet(
      wb,
      'ترتيب الشركاء',
      'ترتيب الشركاء حسب المبيعات',
      period,
      [
        { key: 'rank', header: '#', width: 6 },
        { key: 'name', header: 'الشريك', width: 24 },
        { key: 'code', header: 'الكود', width: 14 },
        { key: 'rate', header: 'العمولة', width: 10, fmt: PCT },
        { key: 'orders', header: 'طلبات', width: 10 },
        { key: 'reversed', header: 'اتلغت', width: 10 },
        { key: 'customers', header: 'عملاء', width: 10 },
        { key: 'sales', header: 'المبيعات', width: 16, fmt: EGP },
        { key: 'share', header: 'من مبيعات المتجر', width: 14, fmt: PCT },
        { key: 'commission', header: 'العمولة', width: 16, fmt: EGP },
        { key: 'challenges', header: 'التحديات', width: 14, fmt: EGP },
        { key: 'campaigns', header: 'الحملات', width: 14, fmt: EGP },
        { key: 'adjustments', header: 'تعديلات', width: 12, fmt: EGP },
        { key: 'total', header: 'الإجمالي', width: 16, fmt: EGP },
        { key: 'paid', header: 'اتحوّل', width: 14, fmt: EGP },
        { key: 'visitors', header: 'زوار الرابط', width: 12 },
        { key: 'conversion', header: 'اشترى منهم', width: 12, fmt: PCT },
        { key: 'posts', header: 'محتوى معتمد', width: 12 },
        { key: 'stars', header: 'تقييم الفريق من 5', width: 14 },
        { key: 'engagement', header: 'التفاعل من المشاهدات', width: 16, fmt: PCT },
        { key: 'phone', header: 'الموبايل', width: 16 },
      ],
      report.ranking.map((r, i) => ({ ...r, ...r.visits, ...r.quality, rank: i + 1 })),
      { totals: ['orders', 'reversed', 'customers', 'sales', 'share', 'commission', 'challenges', 'campaigns', 'adjustments', 'total', 'paid'] }
    );
  }

  if (report.profit) {
    addProfitSheet(wb, report, { who, period });
    addExpectedSheet(wb, report, { who, period });
  }
  if (report.campaigns.length) addCampaignsSheet(wb, report, { period });

  addSheet(
    wb,
    'الطلبات',
    'الطلبات بأكواد الشركاء',
    `${who} · ${period}`,
    [
      { key: 'createdAt', header: 'التاريخ', width: 18, fmt: DATE },
      ...(single ? [] : [{ key: 'partner', header: 'الشريك', width: 22 }]),
      { key: 'order', header: 'رقم الطلب', width: 12 },
      { key: 'customer', header: 'العميل', width: 22 },
      { key: 'base', header: 'قيمة الطلب', width: 16, fmt: EGP },
      { key: 'rate', header: 'النسبة', width: 9, fmt: PCT },
      { key: 'amount', header: 'العمولة', width: 14, fmt: EGP },
      { key: 'status', header: 'حالة العمولة', width: 16 },
    ],
    report.orders.map((o) => ({
      ...o,
      createdAt: new Date(o.createdAt),
      order: o.orderId ? `#${String(o.orderId).slice(-8).toUpperCase()}` : '',
      status: STATUS[o.status] ?? o.status,
    })),
    { totals: ['base', 'amount'] }
  );

  addSheet(
    wb,
    'التحديات',
    'التحديات اللي اتحققت',
    `${who} · ${period}`,
    [
      { key: 'createdAt', header: 'التاريخ', width: 18, fmt: DATE },
      ...(single ? [] : [{ key: 'partner', header: 'الشريك', width: 22 }]),
      { key: 'challenge', header: 'التحدي', width: 24 },
      { key: 'level', header: 'المستوى', width: 9 },
      { key: 'target', header: 'الهدف', width: 9 },
      { key: 'reward', header: 'الجايزة', width: 16 },
      { key: 'value', header: 'القيمة', width: 12 },
      { key: 'status', header: 'الحالة', width: 14 },
    ],
    report.challenges.map((c) => ({
      ...c,
      createdAt: new Date(c.createdAt),
      reward: REWARD[c.rewardType] ?? c.rewardType,
      status: STATUS[c.status] ?? c.status,
    }))
  );

  addSheet(
    wb,
    'السحب',
    'طلبات السحب',
    `${who} · ${period}`,
    [
      { key: 'createdAt', header: 'تاريخ الطلب', width: 18, fmt: DATE },
      ...(single ? [] : [{ key: 'partner', header: 'الشريك', width: 22 }]),
      { key: 'amount', header: 'المبلغ', width: 14, fmt: EGP },
      { key: 'method', header: 'الطريقة', width: 12 },
      { key: 'account', header: 'الحساب', width: 22 },
      { key: 'status', header: 'الحالة', width: 14 },
      { key: 'reference', header: 'رقم العملية', width: 18 },
      { key: 'paidAt', header: 'اتحوّل في', width: 18, fmt: DATE },
    ],
    report.withdrawals.map((w) => ({
      ...w,
      createdAt: new Date(w.createdAt),
      paidAt: w.paidAt ? new Date(w.paidAt) : null,
      method: METHOD[w.method] ?? w.method,
      status: STATUS[w.status] ?? w.status,
    })),
    { totals: ['amount'] }
  );

  return wb;
};

const MOVEMENT = {
  order: 'عمولة طلب',
  challenge: 'جايزة تحدي',
  campaign: 'مكافأة حملة',
  bonus: 'إضافة من الإدارة',
  deduction: 'خصم من الإدارة',
  reversal: 'حركة عكسية',
  withdrawal: 'سحب',
};

/** One partner's statement: opening balance, every movement with the balance after it, closing balance. */
export const buildStatementWorkbook = (statement, { name, code, from, to, team = false }) => {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Oxxila';
  wb.created = new Date();
  const period = from || to ? `الفترة: ${from || 'من الأول'} → ${to || 'النهارده'}` : 'كل الحركات';
  const rows = [...statement.rows].reverse().map((r) => ({
    at: new Date(r.at),
    type: MOVEMENT[r.type] ?? r.type,
    details: [r.title?.ar, r.of ? MOVEMENT[r.of] : '', r.note, r.state ? STATUS[r.state] : ''].filter(Boolean).join(' · '),
    order: r.orderRef ?? '',
    reference: r.reference ?? '',
    in: r.amount > 0 ? r.amount : null,
    out: r.amount < 0 ? -r.amount : null,
    balance: r.balance,
    by: r.by ?? '',
  }));
  addSheet(
    wb,
    'كشف الحساب',
    `كشف حساب ${name} (${code})`,
    `${period} · رصيد أول المدة ${statement.opening} · رصيد آخر المدة ${statement.closing}${statement.demo ? ' · بيانات تجريبية' : ''}`,
    [
      { key: 'at', header: 'التاريخ', width: 18, fmt: DATE },
      { key: 'type', header: 'الحركة', width: 18 },
      { key: 'details', header: 'التفاصيل', width: 40 },
      { key: 'order', header: 'رقم الطلب', width: 12 },
      { key: 'reference', header: 'رقم التحويل', width: 18 },
      { key: 'in', header: 'داخل', width: 14, fmt: EGP },
      { key: 'out', header: 'خارج', width: 14, fmt: EGP },
      { key: 'balance', header: 'الرصيد', width: 14, fmt: EGP },
      ...(team ? [{ key: 'by', header: 'بواسطة', width: 18 }] : []),
    ],
    rows,
    { totals: ['in', 'out'] }
  );
  return wb;
};
