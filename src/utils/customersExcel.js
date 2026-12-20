// src/utils/customersExcel.js
//
// Styled .xlsx of the customers list (same look as the partners report): a summary sheet,
// one row per customer with every phone on file, and one row per saved address.
import ExcelJS from 'exceljs';
import { addSheet } from '../services/partners/excel.js';

const EGP = '#,##0.00 "ج.م"';
const DATE = 'yyyy-mm-dd';
const DATETIME = 'yyyy-mm-dd hh:mm';
const PROVIDER = { local: 'بريد وكلمة سر', google: 'جوجل', facebook: 'فيسبوك' };

const addressText = (address) =>
  [address?.addressLine, address?.isOther ? '' : address?.district?.name, address?.governorate?.name]
    .map((part) => String(part ?? '').trim())
    .filter(Boolean)
    .join('، ');

/**
 * @param customers rows from buildCustomersExport (user fields + phones + order stats)
 * @param meta { filterLabel, generatedAt }
 */
export const buildCustomersWorkbook = async (customers, { filterLabel, generatedAt = new Date() }) => {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Oxxila';
  wb.created = generatedAt;
  const stamp = `${filterLabel} · اتصدّر ${generatedAt.toLocaleString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo' })}`;

  const count = (fn) => customers.filter(fn).length;
  const sum = (key) => customers.reduce((total, c) => total + (Number(c[key]) || 0), 0);
  const summary = [
    ['عدد العملاء', customers.length, null],
    ['عملاء نشطين', count((c) => c.active !== false), null],
    ['عملاء غير نشطين', count((c) => c.active === false), null],
    ['عملاء ليهم رقم موبايل', count((c) => c.phones.length > 0), null],
    ['عملاء من غير رقم', count((c) => c.phones.length === 0), null],
    ['عملاء طلبوا مرة على الأقل', count((c) => c.orders > 0), null],
    ['شركاء معتمدين', count((c) => c.isPartner), null],
    ['عدد الطلبات (من غير الملغية)', sum('orders'), null],
    ['قيمة الطلبات (من غير الملغية)', sum('ordersValue'), EGP],
    ['المدفوع فعلًا', sum('totalPaid'), EGP],
  ];
  addSheet(
    wb,
    'الملخص',
    'بيانات عملاء أوكسيلا',
    stamp,
    [
      { key: 'label', header: 'البند', width: 34 },
      { key: 'value', header: 'القيمة', width: 20 },
    ],
    summary.map(([label, value]) => ({ label, value }))
  ).eachRow((row, n) => {
    if (n > 3) {
      const fmt = summary[n - 4]?.[2];
      if (fmt) row.getCell(2).numFmt = fmt;
      row.getCell(2).font = { bold: true };
    }
  });

  const main = addSheet(
    wb,
    'العملاء',
    'قائمة العملاء',
    stamp,
    [
      { key: 'index', header: '#', width: 6 },
      { key: 'name', header: 'الاسم', width: 24 },
      { key: 'phone', header: 'الموبايل الأساسي', width: 16 },
      { key: 'otherPhones', header: 'أرقام تانية', width: 22 },
      { key: 'email', header: 'البريد الإلكتروني', width: 30 },
      { key: 'governorate', header: 'المحافظة', width: 14 },
      { key: 'address', header: 'العنوان', width: 44 },
      { key: 'status', header: 'الحالة', width: 11 },
      { key: 'partner', header: 'شريك معتمد', width: 11 },
      { key: 'orders', header: 'الطلبات', width: 9 },
      { key: 'ordersValue', header: 'قيمة الطلبات', width: 15, fmt: EGP },
      { key: 'totalPaid', header: 'المدفوع', width: 15, fmt: EGP },
      { key: 'lastOrder', header: 'آخر طلب', width: 17, fmt: DATETIME },
      { key: 'lastActiveAt', header: 'آخر نشاط', width: 17, fmt: DATETIME },
      { key: 'points', header: 'النقاط', width: 9 },
      { key: 'storeCredit', header: 'رصيد المتجر', width: 13, fmt: EGP },
      { key: 'referralCode', header: 'كود الدعوة', width: 12 },
      { key: 'provider', header: 'طريقة التسجيل', width: 14 },
      { key: 'createdAt', header: 'تاريخ التسجيل', width: 13, fmt: DATE },
    ],
    customers.map((c, i) => {
      const address = c.defaultAddress;
      return {
        index: i + 1,
        name: c.name || '—',
        phone: c.phones[0] ?? '',
        otherPhones: c.phones.slice(1).join(' / '),
        email: c.email || '',
        governorate: address?.governorate?.name || c.lastOrderGovernorate || '',
        address: address ? addressText(address) : c.lastOrderAddress || '',
        status: c.active === false ? 'غير نشط' : 'نشط',
        partner: c.isPartner ? 'نعم' : '',
        orders: c.orders,
        ordersValue: c.ordersValue,
        totalPaid: c.totalPaid,
        lastOrder: c.lastOrder ? new Date(c.lastOrder) : null,
        lastActiveAt: c.lastActiveAt ? new Date(c.lastActiveAt) : null,
        points: Number(c.pointsBalance) || 0,
        storeCredit: Number(c.storeCreditBalance) || 0,
        referralCode: c.referralCode || '',
        provider: PROVIDER[c.authProvider] ?? c.authProvider ?? '',
        createdAt: c.createdAt ? new Date(c.createdAt) : null,
      };
    }),
    { totals: ['orders', 'ordersValue', 'totalPaid', 'points', 'storeCredit'] }
  );
  // Phones/email read left-to-right and stay text (keeps the leading 0).
  for (const key of ['phone', 'otherPhones', 'email', 'referralCode']) {
    main.getColumn(key).eachCell((cell, n) => {
      if (n > 3) cell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'ltr' };
    });
  }
  main.getColumn('address').eachCell((cell, n) => {
    if (n > 3) cell.alignment = { horizontal: 'right', vertical: 'middle', wrapText: true };
  });
  // Customers with no phone at all stand out so the team can follow up.
  main.eachRow((row, n) => {
    if (n > 3 && n <= 3 + customers.length && !customers[n - 4].phones.length) {
      row.getCell(3).value = 'لا يوجد';
      row.getCell(3).font = { italic: true, color: { argb: 'FFB42318' } };
    }
  });

  const addressRows = customers.flatMap((c) =>
    (c.addresses ?? []).map((address) => ({
      name: c.name || '—',
      label: address.label || '',
      governorate: address.governorate?.name || '',
      district: address.isOther ? '' : address.district?.name || '',
      addressLine: address.addressLine || '',
      phone: address.phone || '',
      isDefault: address.isDefault ? 'نعم' : '',
    }))
  );
  const addresses = addSheet(
    wb,
    'العناوين',
    'العناوين المحفوظة',
    stamp,
    [
      { key: 'name', header: 'العميل', width: 24 },
      { key: 'label', header: 'اسم العنوان', width: 14 },
      { key: 'governorate', header: 'المحافظة', width: 14 },
      { key: 'district', header: 'المنطقة', width: 16 },
      { key: 'addressLine', header: 'العنوان', width: 50 },
      { key: 'phone', header: 'موبايل التوصيل', width: 16 },
      { key: 'isDefault', header: 'افتراضي', width: 10 },
    ],
    addressRows
  );
  addresses.getColumn('phone').eachCell((cell, n) => {
    if (n > 3) cell.alignment = { horizontal: 'center', vertical: 'middle', readingOrder: 'ltr' };
  });
  addresses.getColumn('addressLine').eachCell((cell, n) => {
    if (n > 3) cell.alignment = { horizontal: 'right', vertical: 'middle', wrapText: true };
  });

  return wb;
};
