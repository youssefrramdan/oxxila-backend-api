// src/controllers/userAdmin.controller.js
// Admin user management (CRUD, activate, password)
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Order from '../models/Order.js';
import User from '../models/User.js';
import ApiError from '../utils/apiError.js';
import ApiFeatures from '../utils/apiFeatures.js';
import sendResponse from '../utils/apiResponse.js';
import { recordAdminActivity } from '../utils/adminActivity.js';
import { onUserCreated } from '../utils/loyalty.js';
import { uniquePhones } from '../utils/phoneNumber.js';
import { recordUserPhones } from '../utils/userPhones.js';
import { buildCustomersWorkbook } from '../utils/customersExcel.js';
import { buildCustomerStages, CUSTOMER_SEGMENTS } from '../utils/customerQuery.js';

/** Loyalty fields change only through the points ledger, never a raw profile update. */
const LOYALTY_FIELDS = ['pointsBalance', 'referralCode', 'referralCoupon', 'referredBy', 'onboarding'];
const withoutLoyaltyFields = (body) =>
  Object.fromEntries(Object.entries(body ?? {}).filter(([key]) => !LOYALTY_FIELDS.includes(key)));

const COUNTED_ORDER_STATUSES = { $nin: ['cancelled'] };
// pr: null leaves out PR orders (free products for partners).
const PAID_ORDER_MATCH = { paymentStatus: 'paid', orderStatus: COUNTED_ORDER_STATUSES, pr: null };
const CUSTOMER_ROLE_MATCH = { role: 'user' };
const roundMoney = (value) => Math.round(value * 100) / 100;
const roundPercent = (value) => Math.round(value * 10) / 10;

const shiftDays = (date, days) => {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
};

const startOfUtcMonth = (date = new Date()) =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));

const startOfUtcYear = (date = new Date()) =>
  new Date(Date.UTC(date.getUTCFullYear(), 0, 1));

const calcTrend = (current, previous) => {
  if (previous === 0) return current > 0 ? 100 : 0;
  return roundPercent(((current - previous) / previous) * 100);
};

/** Batch: orders count, total paid, last order date — for customers table columns */
const buildCustomerOrderStats = async (userIds) => {
  const map = new Map(
    userIds.map((id) => [
      String(id),
      { orders: 0, totalPaid: 0, lastOrder: null },
    ])
  );
  if (!userIds.length) return map;

  const objectIds = userIds.map((id) =>
    id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(String(id))
  );

  const rows = await Order.aggregate([
    {
      $match: {
        user: { $in: objectIds },
        orderStatus: COUNTED_ORDER_STATUSES,
        pr: null,
      },
    },
    {
      $group: {
        _id: '$user',
        orders: { $sum: 1 },
        totalPaid: {
          $sum: {
            $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$totalPrice', 0],
          },
        },
        lastOrder: { $max: '$createdAt' },
      },
    },
  ]);

  for (const row of rows) {
    map.set(String(row._id), {
      orders: row.orders,
      totalPaid: roundMoney(row.totalPaid),
      lastOrder: row.lastOrder,
    });
  }
  return map;
};

/**
 * @desc    Customer Intelligence KPIs (Total Customers + Average LTV only)
 * @route   GET /api/v1/users/stats
 * @access  Admin
 */
export const getCustomerStats = asyncHandler(async (req, res) => {
  const now = new Date();
  const monthStart = startOfUtcMonth(now);
  const previousMonthStart = startOfUtcMonth(shiftDays(monthStart, -1));
  const yearStart = startOfUtcYear(now);
  const previousYearStart = startOfUtcYear(new Date(Date.UTC(now.getUTCFullYear() - 1, 0, 1)));
  const previousYearEnd = shiftDays(yearStart, -1);

  // Count per quick tab on the customers page.
  const segmentEntries = Object.keys(CUSTOMER_SEGMENTS);
  const segmentCountsPromise = Promise.all(
    segmentEntries.map(async (segment) => {
      const { stages } = buildCustomerStages({ segment }, now);
      const [row] = await User.aggregate([...stages, { $count: 'n' }]);
      return [segment, row?.n ?? 0];
    })
  );

  const [
    totalCustomers,
    newThisMonth,
    previousMonthNew,
    [currentLtvAgg],
    [previousYearLtvAgg],
  ] = await Promise.all([
    User.countDocuments(CUSTOMER_ROLE_MATCH),
    User.countDocuments({ ...CUSTOMER_ROLE_MATCH, createdAt: { $gte: monthStart, $lte: now } }),
    User.countDocuments({
      ...CUSTOMER_ROLE_MATCH,
      createdAt: { $gte: previousMonthStart, $lt: monthStart },
    }),
    Order.aggregate([
      { $match: { ...PAID_ORDER_MATCH, createdAt: { $gte: yearStart, $lte: now } } },
      {
        $group: {
          _id: '$user',
          spend: { $sum: '$totalPrice' },
        },
      },
      {
        $group: {
          _id: null,
          totalSpend: { $sum: '$spend' },
          payingCustomers: { $sum: 1 },
        },
      },
    ]),
    Order.aggregate([
      {
        $match: {
          ...PAID_ORDER_MATCH,
          createdAt: { $gte: previousYearStart, $lte: previousYearEnd },
        },
      },
      {
        $group: {
          _id: '$user',
          spend: { $sum: '$totalPrice' },
        },
      },
      {
        $group: {
          _id: null,
          totalSpend: { $sum: '$spend' },
          payingCustomers: { $sum: 1 },
        },
      },
    ]),
  ]);

  const currentPaying = currentLtvAgg?.payingCustomers ?? 0;
  const previousPaying = previousYearLtvAgg?.payingCustomers ?? 0;
  const averageLtv =
    currentPaying > 0 ? roundMoney((currentLtvAgg.totalSpend ?? 0) / currentPaying) : 0;
  const previousAverageLtv =
    previousPaying > 0
      ? roundMoney((previousYearLtvAgg.totalSpend ?? 0) / previousPaying)
      : 0;
  const ltvTrend = calcTrend(averageLtv, previousAverageLtv);

  const segments = Object.fromEntries(await segmentCountsPromise);

  sendResponse(res, {
    message: 'Customer stats retrieved successfully',
    data: {
      segments,
      totalCustomers: {
        value: totalCustomers,
        newThisMonth,
        trendLabel: `+${newThisMonth} this month`,
        trend: calcTrend(newThisMonth, previousMonthNew),
      },
      averageLtv: {
        value: averageLtv,
        trend: ltvTrend,
        trendLabel: `${ltvTrend >= 0 ? '+' : ''}${ltvTrend}% vs last year`,
      },
    },
  });
});

/**
 * @desc    List all users (customers table: name/email/avatar + orders/totalPaid/lastOrder)
 * @route   GET /api/v1/users
 * @access  Admin
 */
export const getAllUsers = asyncHandler(async (req, res) => {
  // Customers page: filters / sorts on order stats and activity (see utils/customerQuery.js).
  if (req.query.role === 'user') {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 100);
    const { stages, sort } = buildCustomerStages(req.query);
    const [result] = await User.aggregate([
      ...stages,
      { $sort: sort },
      { $facet: { data: [{ $skip: (page - 1) * limit }, { $limit: limit }], total: [{ $count: 'n' }] } },
    ]);
    const totalDocuments = result?.total?.[0]?.n ?? 0;
    const data = (result?.data ?? []).map((user) => ({
      ...user,
      phones: uniquePhones([user.phone, ...(user.phones ?? [])]),
      totalSpend: user.totalPaid,
    }));
    return sendResponse(res, {
      message: 'Users retrieved successfully',
      data,
      pagination: {
        currentPage: page,
        limit,
        numberOfPages: Math.ceil(totalDocuments / limit),
        totalDocuments,
        nextPage: page * limit < totalDocuments ? page + 1 : null,
        prevPage: page > 1 ? page - 1 : null,
        results: data.length,
      },
    });
  }

  const features = new ApiFeatures(User.find(), req.query)
    .filter()
    .search(['name', 'email', 'phone', 'phones'])
    .sort()
    .limitFields();

  await features.paginate();

  const users = await features.mongooseQuery.lean();
  const statsByUser = await buildCustomerOrderStats(users.map((u) => u._id));
  const pagination = features.getPaginationResult();

  const data = users.map((user) => {
    const stats = statsByUser.get(String(user._id)) ?? {
      orders: 0,
      totalPaid: 0,
      lastOrder: null,
    };
    return {
      ...user,
      orders: stats.orders,
      totalPaid: stats.totalPaid,
      totalSpend: stats.totalPaid,
      lastOrder: stats.lastOrder,
    };
  });

  sendResponse(res, {
    message: 'Users retrieved successfully',
    data,
    pagination: { ...pagination, results: data.length },
  });
});

/**
 * @desc    Get one user (customer detail: + orders / totalSpend / lastOrder)
 * @route   GET /api/v1/users/:id
 * @access  Admin
 */
export const getSpecificUser = asyncHandler(async (req, res, next) => {
  const user = await User.findById(req.params.id).lean();
  if (!user) return next(new ApiError(`No user found with id: ${req.params.id}`, 404));

  const [statsByUser, orderPhones] = await Promise.all([
    buildCustomerOrderStats([user._id]),
    Order.distinct('shippingAddress.phone', { user: user._id }),
  ]);
  const stats = statsByUser.get(String(user._id)) ?? {
    orders: 0,
    totalPaid: 0,
    lastOrder: null,
  };

  // Every number the customer has given: account, saved list, addresses and orders
  // (orders are read live so numbers show even before the backfill has run).
  const phones = uniquePhones([
    user.phone,
    ...(user.phones ?? []),
    ...(user.addresses ?? []).map((address) => address.phone),
    ...orderPhones,
  ]);

  sendResponse(res, {
    message: 'User retrieved successfully',
    data: {
      ...user,
      phones,
      orders: stats.orders,
      totalPaid: stats.totalPaid,
      totalSpend: stats.totalPaid,
      lastOrder: stats.lastOrder,
    },
  });
});

/**
 * @desc    Create user
 * @route   POST /api/v1/users
 * @access  Admin
 */
export const createUser = asyncHandler(async (req, res) => {
  const user = await User.create(withoutLoyaltyFields(req.body));
  await recordUserPhones(user._id, user.phone);
  await onUserCreated(user);
  recordAdminActivity(req, {
    tab: 'customers',
    action: 'create',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: `Created customer "${user.name || user.email}"`,
  });
  sendResponse(res, { statusCode: 201, message: 'User created successfully', data: user });
});

/**
 * @desc    Update user (excludes password/role from body)
 * @route   PUT /api/v1/users/:id
 * @access  Admin
 */
export const updateUser = asyncHandler(async (req, res, next) => {
  const { password, role, ...rest } = withoutLoyaltyFields(req.body);
  const existing = await User.findById(req.params.id).lean();
  if (!existing) return next(new ApiError(`No user found with id: ${req.params.id}`, 404));

  const user = await User.findByIdAndUpdate(req.params.id, rest, {
    new: true,
    runValidators: true,
  });
  if (rest.phone) await recordUserPhones(user._id, rest.phone);

  recordAdminActivity(req, {
    tab: 'customers',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: `Updated customer "${user.name || user.email}"`,
  });

  sendResponse(res, { message: 'User updated successfully', data: user });
});

/**
 * @desc    Delete user
 * @route   DELETE /api/v1/users/:id
 * @access  Admin
 */
export const deleteUser = asyncHandler(async (req, res, next) => {
  const user = await User.findById(req.params.id);
  if (!user) return next(new ApiError(`No user found with id: ${req.params.id}`, 404));

  recordAdminActivity(req, {
    tab: 'customers',
    action: 'delete',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: `Deleted customer "${user.name || user.email}"`,
  });

  await user.deleteOne();
  sendResponse(res, { message: 'User deleted successfully' });
});

/**
 * @desc    Activate user
 * @route   PATCH /api/v1/users/activate/:id
 * @access  Admin
 */
export const activateSpecificUser = asyncHandler(async (req, res, next) => {
  const user = await User.findByIdAndUpdate(req.params.id, { active: true }, { new: true });
  if (!user) return next(new ApiError(`No user found with id: ${req.params.id}`, 404));

  recordAdminActivity(req, {
    tab: 'customers',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: `Activated customer "${user.name || user.email}"`,
  });

  sendResponse(res, { message: 'User activated successfully', data: user });
});

/**
 * @desc    Change user password
 * @route   PATCH /api/v1/users/changePassword/:id
 * @access  Admin
 */
export const changeUserPassword = asyncHandler(async (req, res, next) => {
  const user = await User.findById(req.params.id).select('+password');
  if (!user) return next(new ApiError(`No user found with id: ${req.params.id}`, 404));

  user.password = req.body.password;
  await user.save();

  recordAdminActivity(req, {
    tab: 'customers',
    action: 'update',
    resourceType: 'user',
    resourceId: user._id,
    resourceLabel: user.name || user.email,
    summary: `Changed password for customer "${user.name || user.email}"`,
  });

  sendResponse(res, { message: "User's password updated successfully", data: user });
});

/** Arabic description of the active filters, printed under the sheet titles. */
const EXPORT_LABELS = {
  segment: {
    all: 'كل العملاء',
    activeToday: 'نشطين النهارده',
    orderedToday: 'طلبوا النهارده',
    new: 'عملاء جدد (آخر 7 أيام)',
    ordered: 'طلبوا (مرة على الأقل)',
    noOrders: 'ماطلبوش لسه',
    repeat: 'طلبوا أكتر من مرة',
    partners: 'الشركاء المعتمدين',
    noPhone: 'من غير رقم موبايل',
    inactive: 'الحسابات الموقوفة',
  },
  orders: { none: 'من غير طلبات', any: 'طلبوا مرة على الأقل', repeat: 'طلبوا أكتر من مرة' },
  lastOrder: {
    today: 'آخر طلب النهارده',
    '7d': 'آخر طلب خلال 7 أيام',
    '30d': 'آخر طلب خلال 30 يوم',
    '90d': 'آخر طلب خلال 90 يوم',
    over90d: 'آخر طلب من أكتر من 90 يوم',
  },
  activity: { today: 'نشطين النهارده', '7d': 'نشطين آخر 7 أيام', '30d': 'نشطين آخر 30 يوم', never: 'مادخلوش من ساعة التتبع' },
  registered: { today: 'سجّلوا النهارده', '7d': 'سجّلوا آخر 7 أيام', '30d': 'سجّلوا آخر 30 يوم', '90d': 'سجّلوا آخر 90 يوم' },
  phone: { with: 'ليهم رقم', without: 'من غير رقم' },
};

/**
 * @desc    Export customers to a styled .xlsx (same filters as the list: keyword, active)
 * @route   GET /api/v1/users/export
 * @access  Admin
 */
export const exportCustomers = asyncHandler(async (req, res) => {
  // Same filters and order as the list on screen.
  const { stages, sort } = buildCustomerStages(req.query);
  const matched = await User.aggregate([...stages, { $sort: sort }, { $project: { _id: 1 } }]);
  const ids = matched.map((row) => row._id);
  const position = new Map(ids.map((id, i) => [String(id), i]));
  const users = (
    await User.find({ _id: { $in: ids } })
      .select('name email phone phones addresses active authProvider partner.isPartner pointsBalance storeCreditBalance referralCode createdAt lastActiveAt')
      .lean()
  ).sort((a, b) => position.get(String(a._id)) - position.get(String(b._id)));

  // Per customer: counted orders, their value, paid amount, last order (with its address) and order phones.
  const stats = await Order.aggregate([
    { $match: { user: { $in: ids }, pr: null } },
    { $sort: { createdAt: 1 } },
    {
      $group: {
        _id: '$user',
        orders: { $sum: { $cond: [{ $eq: ['$orderStatus', 'cancelled'] }, 0, 1] } },
        ordersValue: { $sum: { $cond: [{ $eq: ['$orderStatus', 'cancelled'] }, 0, '$totalPrice'] } },
        totalPaid: {
          $sum: {
            $cond: [
              { $and: [{ $eq: ['$paymentStatus', 'paid'] }, { $ne: ['$orderStatus', 'cancelled'] }] },
              '$totalPrice',
              0,
            ],
          },
        },
        lastOrder: { $last: '$createdAt' },
        lastAddress: { $last: '$shippingAddress' },
        phones: { $push: '$shippingAddress.phone' },
      },
    },
  ]);
  const byUser = new Map(stats.map((row) => [String(row._id), row]));

  const customers = users.map((user) => {
    const s = byUser.get(String(user._id));
    const addresses = user.addresses ?? [];
    const last = s?.lastAddress;
    return {
      ...user,
      isPartner: Boolean(user.partner?.isPartner),
      phones: uniquePhones([
        user.phone,
        ...(user.phones ?? []),
        ...addresses.map((address) => address.phone),
        ...(s?.phones ?? []),
      ]),
      defaultAddress: addresses.find((address) => address.isDefault) ?? addresses[0] ?? null,
      lastOrderGovernorate: last?.governorateName ?? '',
      lastOrderAddress: last
        ? [last.addressLine, last.isOther ? '' : last.districtName, last.governorateName].filter(Boolean).join('، ')
        : '',
      orders: s?.orders ?? 0,
      ordersValue: roundMoney(s?.ordersValue ?? 0),
      totalPaid: roundMoney(s?.totalPaid ?? 0),
      lastOrder: s?.lastOrder ?? null,
    };
  });

  const q = req.query;
  const keyword = String(q.keyword ?? '').trim();
  const pick = (map, key) => (key && map[key] ? map[key] : '');
  const filterLabel = [
    pick(EXPORT_LABELS.segment, q.segment) || 'كل العملاء',
    pick(EXPORT_LABELS.orders, q.orders),
    pick(EXPORT_LABELS.lastOrder, q.lastOrder),
    pick(EXPORT_LABELS.activity, q.activity),
    pick(EXPORT_LABELS.registered, q.registered),
    pick(EXPORT_LABELS.phone, q.phone),
    keyword ? `بحث: ${keyword}` : '',
    `(${customers.length})`,
  ]
    .filter(Boolean)
    .join(' · ');
  const workbook = await buildCustomersWorkbook(customers, { filterLabel });
  const day = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="oxxila-customers-${day}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
});
