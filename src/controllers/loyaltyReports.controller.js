// src/controllers/loyaltyReports.controller.js
//
// Coupons report (store coupons vs customer invite codes vs reward coupons) and points report.
// "Net sales" = what customers paid after discounts; products carry no cost price, so this is
// revenue, not margin.
import asyncHandler from 'express-async-handler';
import Order from '../models/Order.js';
import PointsTransaction from '../models/PointsTransaction.js';
import User from '../models/User.js';
import sendResponse from '../utils/apiResponse.js';
import { csvFilename, sendCsvResponse } from '../utils/csvExport.js';
import { formatReportPeriodIso, resolveReportDateRange } from '../utils/reportDateRange.js';
import { reconcilePendingPoints } from '../utils/loyalty.js';

const roundMoney = (value) => Math.round((Number(value) || 0) * 100) / 100;
// pr: null leaves out PR orders (free products for partners).
const SALES_MATCH = { paymentStatus: 'paid', orderStatus: { $nin: ['cancelled'] }, pr: null };
const SOURCES = ['admin', 'referral', 'reward'];

/**
 * Coupon source for an order. Orders placed before the snapshot fields existed have no
 * couponSource: infer it from the coupon (owner → referral, assignedTo → reward).
 */
const sourceExpr = {
  $ifNull: [
    '$couponSource',
    {
      $cond: [
        { $ifNull: ['$coupon.owner', false] },
        'referral',
        { $cond: [{ $ifNull: ['$coupon.assignedTo', false] }, 'reward', 'admin'] },
      ],
    },
  ],
};
const couponDiscountExpr = {
  $ifNull: ['$couponDiscountAmount', { $subtract: ['$discountAmount', { $ifNull: ['$promotionDiscountAmount', 0] }] }],
};

const couponOrdersPipeline = (start, end) => [
  { $match: { ...SALES_MATCH, couponId: { $ne: null }, createdAt: { $gte: start, $lte: end } } },
  { $lookup: { from: 'coupons', localField: 'couponId', foreignField: '_id', as: 'coupon' } },
  { $unwind: { path: '$coupon', preserveNullAndEmptyArrays: true } },
  {
    $addFields: {
      source: sourceExpr,
      owner: { $ifNull: ['$couponOwner', '$coupon.owner'] },
      couponDiscount: { $max: [0, couponDiscountExpr] },
    },
  },
];

const buildCouponReport = async (query) => {
  const { start, end, periodDays } = resolveReportDateRange(query);
  const sourceFilter = SOURCES.includes(query.source) ? query.source : null;

  const [allSales] = await Order.aggregate([
    { $match: { ...SALES_MATCH, createdAt: { $gte: start, $lte: end } } },
    { $group: { _id: null, orders: { $sum: 1 }, net: { $sum: '$totalPrice' } } },
  ]);

  const base = couponOrdersPipeline(start, end);
  const filtered = sourceFilter ? [...base, { $match: { source: sourceFilter } }] : base;

  const [bySource, byCoupon, daily, topReferrers] = await Promise.all([
    Order.aggregate([
      ...base,
      {
        $group: {
          _id: '$source',
          orders: { $sum: 1 },
          grossSales: { $sum: '$subtotal' },
          discountGiven: { $sum: '$couponDiscount' },
          netSales: { $sum: '$totalPrice' },
        },
      },
    ]),
    Order.aggregate([
      ...filtered,
      {
        $group: {
          _id: '$couponId',
          code: { $first: '$couponCode' },
          source: { $first: '$source' },
          owner: { $first: '$owner' },
          orders: { $sum: 1 },
          buyers: { $addToSet: '$user' },
          grossSales: { $sum: '$subtotal' },
          discountGiven: { $sum: '$couponDiscount' },
          netSales: { $sum: '$totalPrice' },
        },
      },
      { $sort: { netSales: -1 } },
      { $limit: 200 },
      { $lookup: { from: 'users', localField: 'owner', foreignField: '_id', as: 'ownerDoc' } },
      {
        $project: {
          code: 1,
          source: 1,
          orders: 1,
          grossSales: 1,
          discountGiven: 1,
          netSales: 1,
          uniqueBuyers: { $size: '$buyers' },
          owner: {
            $cond: [
              { $gt: [{ $size: '$ownerDoc' }, 0] },
              { _id: { $first: '$ownerDoc._id' }, name: { $first: '$ownerDoc.name' } },
              null,
            ],
          },
        },
      },
    ]),
    Order.aggregate([
      ...filtered,
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          netSales: { $sum: '$totalPrice' },
          orders: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Order.aggregate([
      ...base,
      { $match: { source: 'referral', owner: { $ne: null } } },
      {
        $group: {
          _id: '$owner',
          orders: { $sum: 1 },
          buyers: { $addToSet: '$user' },
          netSales: { $sum: '$totalPrice' },
        },
      },
      { $sort: { netSales: -1 } },
      { $limit: 10 },
      { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
      {
        $project: {
          orders: 1,
          netSales: 1,
          uniqueBuyers: { $size: '$buyers' },
          name: { $first: '$user.name' },
          referralCode: { $first: '$user.referralCode' },
        },
      },
    ]),
  ]);

  const sourceRow = (source) => {
    const row = bySource.find((entry) => entry._id === source);
    return {
      source,
      orders: row?.orders ?? 0,
      grossSales: roundMoney(row?.grossSales),
      discountGiven: roundMoney(row?.discountGiven),
      netSales: roundMoney(row?.netSales),
    };
  };
  const sources = SOURCES.map(sourceRow);
  const totals = sources.reduce(
    (acc, row) => ({
      orders: acc.orders + row.orders,
      grossSales: acc.grossSales + row.grossSales,
      discountGiven: acc.discountGiven + row.discountGiven,
      netSales: acc.netSales + row.netSales,
    }),
    { orders: 0, grossSales: 0, discountGiven: 0, netSales: 0 }
  );

  return {
    period: { ...formatReportPeriodIso(start, end), periodDays },
    kpis: {
      couponOrders: totals.orders,
      grossSales: roundMoney(totals.grossSales),
      discountGiven: roundMoney(totals.discountGiven),
      netSales: roundMoney(totals.netSales),
      averageOrder: totals.orders ? roundMoney(totals.netSales / totals.orders) : 0,
      shareOfOrders: allSales?.orders ? Math.round((totals.orders / allSales.orders) * 1000) / 10 : 0,
      shareOfSales: allSales?.net ? Math.round((totals.netSales / allSales.net) * 1000) / 10 : 0,
    },
    sources,
    coupons: byCoupon.map((row) => ({
      couponId: row._id,
      code: row.code,
      source: row.source,
      owner: row.owner,
      orders: row.orders,
      uniqueBuyers: row.uniqueBuyers,
      grossSales: roundMoney(row.grossSales),
      discountGiven: roundMoney(row.discountGiven),
      netSales: roundMoney(row.netSales),
      averageOrder: row.orders ? roundMoney(row.netSales / row.orders) : 0,
    })),
    daily: daily.map((row) => ({ date: row._id, netSales: roundMoney(row.netSales), orders: row.orders })),
    topReferrers: topReferrers.map((row) => ({
      userId: row._id,
      name: row.name ?? '—',
      referralCode: row.referralCode ?? null,
      orders: row.orders,
      uniqueBuyers: row.uniqueBuyers,
      netSales: roundMoney(row.netSales),
    })),
  };
};

/** @route GET /api/v1/reports/coupons */
export const getCouponsReport = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Coupons report', data: await buildCouponReport(req.query) });
});

/** @route GET /api/v1/reports/coupons/export */
export const exportCouponsReportCsv = asyncHandler(async (req, res) => {
  const report = await buildCouponReport(req.query);
  const { start, end } = resolveReportDateRange(req.query);
  sendCsvResponse(
    res,
    csvFilename('coupons-report', start, end),
    ['Code', 'Source', 'Owner', 'Orders', 'Unique buyers', 'Gross sales', 'Discount given', 'Net sales', 'Average order'],
    report.coupons.map((row) => [
      row.code,
      row.source,
      row.owner?.name ?? '',
      row.orders,
      row.uniqueBuyers,
      row.grossSales,
      row.discountGiven,
      row.netSales,
      row.averageOrder,
    ])
  );
});

/** @route GET /api/v1/reports/points */
export const getPointsReport = asyncHandler(async (req, res) => {
  const { start, end, periodDays } = resolveReportDateRange(req.query);
  await reconcilePendingPoints();

  const [byKind, outstanding, pendingAll, topEarners, rewardsRedeemed] = await Promise.all([
    PointsTransaction.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end } } },
      { $group: { _id: { kind: '$kind', status: '$status' }, points: { $sum: '$points' }, count: { $sum: 1 } } },
    ]),
    User.aggregate([{ $group: { _id: null, points: { $sum: '$pointsBalance' }, holders: { $sum: { $cond: [{ $gt: ['$pointsBalance', 0] }, 1, 0] } } } }]),
    PointsTransaction.aggregate([{ $match: { status: 'pending' } }, { $group: { _id: null, points: { $sum: '$points' } } }]),
    PointsTransaction.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end }, status: 'confirmed', points: { $gt: 0 } } },
      { $group: { _id: '$user', points: { $sum: '$points' } } },
      { $sort: { points: -1 } },
      { $limit: 10 },
      { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
      { $project: { points: 1, name: { $first: '$user.name' }, balance: { $first: '$user.pointsBalance' } } },
    ]),
    PointsTransaction.aggregate([
      { $match: { createdAt: { $gte: start, $lte: end }, kind: 'redeem' } },
      { $group: { _id: '$reward', count: { $sum: 1 }, points: { $sum: '$points' } } },
      { $lookup: { from: 'rewards', localField: '_id', foreignField: '_id', as: 'reward' } },
      { $project: { count: 1, points: 1, nameEn: { $first: '$reward.nameEn' }, nameAr: { $first: '$reward.nameAr' }, type: { $first: '$reward.type' } } },
      { $sort: { count: -1 } },
    ]),
  ]);

  const sum = (predicate) =>
    byKind.filter((row) => predicate(row._id)).reduce((total, row) => total + row.points, 0);

  sendResponse(res, {
    message: 'Points report',
    data: {
      period: { ...formatReportPeriodIso(start, end), periodDays },
      kpis: {
        issued: sum(({ status, kind }) => status === 'confirmed' && !['redeem', 'reversal'].includes(kind) && kind !== 'admin_adjust'),
        adjusted: sum(({ kind }) => kind === 'admin_adjust'),
        pending: pendingAll[0]?.points ?? 0,
        redeemed: Math.abs(sum(({ kind }) => kind === 'redeem')),
        reversed: Math.abs(sum(({ kind }) => kind === 'reversal')) + sum(({ status }) => status === 'reversed'),
        outstanding: outstanding[0]?.points ?? 0,
        holders: outstanding[0]?.holders ?? 0,
      },
      byKind: byKind.map((row) => ({ kind: row._id.kind, status: row._id.status, points: row.points, count: row.count })),
      topEarners: topEarners.map((row) => ({ userId: row._id, name: row.name ?? '—', points: row.points, balance: row.balance ?? 0 })),
      rewardsRedeemed: rewardsRedeemed.map((row) => ({
        rewardId: row._id,
        nameEn: row.nameEn ?? '—',
        nameAr: row.nameAr ?? '—',
        type: row.type ?? null,
        count: row.count,
        points: Math.abs(row.points),
      })),
    },
  });
});
