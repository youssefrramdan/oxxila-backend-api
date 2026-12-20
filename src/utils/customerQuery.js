// src/utils/customerQuery.js
//
// One place for the admin customers filters, so the list, the tab counts and the Excel export
// always agree. Order stats come from a $lookup (counted orders exclude cancelled ones).
import Order from '../models/Order.js';

const CAIRO = 'Africa/Cairo';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Midnight in Cairo for the given instant (the store's "today"). */
export const cairoDayStart = (now = new Date()) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: CAIRO,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  );
  const wallAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offset = wallAsUtc - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offset);
};

/** 'today' | '7d' | '30d' | '90d' → start instant; anything else → null. */
const since = (window, now) => {
  if (window === 'today') return cairoDayStart(now);
  const days = { '7d': 7, '30d': 30, '90d': 90 }[window];
  return days ? new Date(now.getTime() - days * DAY_MS) : null;
};

/** Quick tabs on the customers page; each is a preset of the filters below. */
export const CUSTOMER_SEGMENTS = {
  all: {},
  activeToday: { activity: 'today' },
  orderedToday: { lastOrder: 'today' },
  new: { registered: '7d' },
  ordered: { orders: 'any' },
  noOrders: { orders: 'none' },
  repeat: { orders: 'repeat' },
  partners: { partner: 'true' },
  noPhone: { phone: 'without' },
  inactive: { active: 'false' },
};

const SORTS = {
  '-createdAt': { createdAt: -1 },
  createdAt: { createdAt: 1 },
  '-orders': { orders: -1, ordersValue: -1 },
  '-ordersValue': { ordersValue: -1 },
  '-totalPaid': { totalPaid: -1 },
  '-lastOrder': { lastOrder: -1 },
  '-lastActiveAt': { lastActiveAt: -1 },
  name: { name: 1 },
};

const SAFE_FIELDS = {
  name: 1,
  email: 1,
  phone: 1,
  phones: 1,
  avatar: 1,
  role: 1,
  active: 1,
  createdAt: 1,
  updatedAt: 1,
  lastActiveAt: 1,
  authProvider: 1,
  pointsBalance: 1,
  storeCreditBalance: 1,
  referralCode: 1,
  'partner.isPartner': 1,
};

const emptyPhone = { $or: [{ phone: '' }, { phone: null }, { phone: { $exists: false } }] };
const emptyPhones = { $or: [{ phones: { $size: 0 } }, { phones: { $exists: false } }] };

/**
 * Aggregation stages for the customers list.
 * query: keyword, active, segment, orders (none|any|repeat), lastOrder (today|7d|30d|90d|over90d),
 *        activity (today|7d|30d|never), registered (today|7d|30d|90d), phone (with|without),
 *        partner ('true'), sort.
 */
export const buildCustomerStages = (rawQuery = {}, now = new Date()) => {
  const q = { ...(CUSTOMER_SEGMENTS[rawQuery.segment] ?? {}), ...rawQuery };
  const and = [{ role: 'user' }];

  if (q.active === 'false' || q.active === false) and.push({ active: false });
  if (q.active === 'true' || q.active === true) and.push({ active: true });

  const keyword = String(q.keyword ?? '').trim();
  if (keyword) {
    const regex = { $regex: keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    and.push({ $or: [{ name: regex }, { email: regex }, { phone: regex }, { phones: regex }] });
  }
  if (q.partner === 'true') and.push({ 'partner.isPartner': true });
  if (q.phone === 'with') and.push({ $nor: [{ $and: [emptyPhone, emptyPhones] }] });
  if (q.phone === 'without') and.push(emptyPhone, emptyPhones);

  const registeredFrom = since(q.registered, now);
  if (registeredFrom) and.push({ createdAt: { $gte: registeredFrom } });
  if (q.activity === 'never') and.push({ lastActiveAt: null });
  else {
    const activeFrom = since(q.activity, now);
    if (activeFrom) and.push({ lastActiveAt: { $gte: activeFrom } });
  }

  const statsMatch = {};
  if (q.orders === 'none') statsMatch.orders = 0;
  if (q.orders === 'any') statsMatch.orders = { $gte: 1 };
  if (q.orders === 'repeat') statsMatch.orders = { $gte: 2 };
  if (q.lastOrder === 'over90d') statsMatch.lastOrder = { $lt: new Date(now.getTime() - 90 * DAY_MS) };
  else {
    const orderedFrom = since(q.lastOrder, now);
    if (orderedFrom) statsMatch.lastOrder = { $gte: orderedFrom };
  }

  const notCancelled = { $ne: ['$orderStatus', 'cancelled'] };
  const stages = [
    { $match: { $and: and } },
    { $project: SAFE_FIELDS },
    {
      $lookup: {
        from: Order.collection.name,
        let: { uid: '$_id' },
        pipeline: [
          { $match: { pr: null, $expr: { $eq: ['$user', '$$uid'] } } },
          {
            $group: {
              _id: null,
              orders: { $sum: { $cond: [notCancelled, 1, 0] } },
              ordersValue: { $sum: { $cond: [notCancelled, '$totalPrice', 0] } },
              totalPaid: {
                $sum: { $cond: [{ $and: [notCancelled, { $eq: ['$paymentStatus', 'paid'] }] }, '$totalPrice', 0] },
              },
              lastOrder: { $max: '$createdAt' },
            },
          },
        ],
        as: 'stats',
      },
    },
    {
      $addFields: {
        orders: { $ifNull: [{ $first: '$stats.orders' }, 0] },
        ordersValue: { $round: [{ $ifNull: [{ $first: '$stats.ordersValue' }, 0] }, 2] },
        totalPaid: { $round: [{ $ifNull: [{ $first: '$stats.totalPaid' }, 0] }, 2] },
        lastOrder: { $ifNull: [{ $first: '$stats.lastOrder' }, null] },
      },
    },
    { $project: { stats: 0 } },
  ];
  if (Object.keys(statsMatch).length) stages.push({ $match: statsMatch });

  const sort = { ...(SORTS[q.sort] ?? SORTS['-createdAt']), _id: -1 };
  return { stages, sort };
};
