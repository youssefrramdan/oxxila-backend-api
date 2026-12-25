// src/scripts/partnerDemo.js
//
// Sample data for one partner, to present the partner programme with their account.
//
//   node src/scripts/partnerDemo.js starter                 opens the starter campaigns and challenges to every partner, once
//   node src/scripts/partnerDemo.js dry     --code OXXX22   what would be written, writes nothing
//   node src/scripts/partnerDemo.js add     --code OXXX22
//   node src/scripts/partnerDemo.js refresh --code OXXX22   the same data with today's dates (run it on the day)
//   node src/scripts/partnerDemo.js remove  --code OXXX22
//
// The sample data touches no store orders, stock or email, and removing it puts the partner's level back. While it is
// loaded, everything this partner does in campaigns is sample too and is cleared with it. The starter campaigns and
// challenges are real: they stay, hold stock like any campaign, and once open this script never edits them.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { readyCover } from '../constants/campaignCovers.js';
import { CAMPAIGNS, CHALLENGES, CUSTOMERS, MESSAGES } from '../constants/partnerDemoContent.js';
import CampaignEntry from '../models/CampaignEntry.js';
import ChallengeAward from '../models/ChallengeAward.js';
import ChallengeRound from '../models/ChallengeRound.js';
import CommissionTransaction from '../models/CommissionTransaction.js';
import LoyaltySettings from '../models/LoyaltySettings.js';
import PartnerCampaign from '../models/PartnerCampaign.js';
import PartnerChallenge from '../models/PartnerChallenge.js';
import PartnerContent from '../models/PartnerContent.js';
import PartnerDemo from '../models/PartnerDemo.js';
import PartnerGift from '../models/PartnerGift.js';
import PartnerNotification from '../models/PartnerNotification.js';
import PartnerVisit from '../models/PartnerVisit.js';
import Product from '../models/Product.js';
import User from '../models/User.js';
import { syncPrStock } from '../utils/prOrders.js';
import WithdrawalRequest from '../models/WithdrawalRequest.js';
import { endOfNextMonth, monthOf } from '../services/partners/levels.js';
import { personalize } from '../services/partners/messages.js';
import { applyPartnerDiscount, getPartnerSettings, measure, periodWindow, roundMoney } from '../services/partners/program.js';
import { cairoDay } from '../services/partners/sources.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const newId = () => new mongoose.Types.ObjectId();

/** The same "random" numbers every run, so a refresh shows the same story with new dates. */
const random = (seed) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

// ── The numbers (pure) ──

/** Delivered sales and commission rate of the last six months, oldest first. The last one is this month. */
export const MONTHS = [
  { sales: 4200, rate: 20 },
  { sales: 7800, rate: 22 },
  { sales: 12400, rate: 22 },
  { sales: 17600, rate: 25 },
  { sales: 24000, rate: 25 },
  { sales: 32000, rate: 25, delivered: 31, onWay: 5, cancelled: 2 },
];
const WEIGHTS = [['ig', 0.34], ['wa', 0.24], ['tt', 0.16], ['fb', 0.12], [null, 0.09], ['qr', 0.05]];
const VISITS = { ig: 412, wa: 236, tt: 168, fb: 94, direct: 71, qr: 18 };

const pickWeighted = (r) => {
  let left = r;
  for (const [via, w] of WEIGHTS) { left -= w; if (left < 0) return via; }
  return null;
};

/** Order values built from real product prices (10% off with the code), adding up to about `total`. */
export const basketValues = (total, count, prices, rnd) => {
  const out = [];
  let left = total;
  for (let i = 0; i < count; i += 1) {
    const aim = (left / (count - i)) * (i === count - 1 ? 1 : 0.6 + rnd() * 0.65);
    let sum = 0;
    do sum += prices[Math.floor(rnd() * prices.length)] * 0.9;
    while (sum + Math.min(...prices) * 0.45 < aim);
    // Whole pounds, and the last order lands on the total.
    const value = i === count - 1 && count > 1 && left > 200 ? Math.round(left) : Math.round(sum);
    out.push(value);
    left -= value;
  }
  return out;
};

/** Sample orders of six months as commission rows. `now` decides every date. */
export const buildOrders = ({ partnerId, prices, now = new Date(), seed = 22 }) => {
  const rnd = random(seed);
  const people = CUSTOMERS.map((name) => ({ _id: newId(), name }));
  let known = 6; // customers grow with time
  const months = [monthOf(now)];
  while (months.length < MONTHS.length) months.unshift(monthOf(new Date(+months[0].start - 1)));
  const rows = [];
  MONTHS.forEach((m, i) => {
    const { start, end } = months[i];
    const current = i === MONTHS.length - 1;
    const good = m.delivered ?? Math.round(m.sales / 1000);
    const total = good + (m.onWay ?? 0) + (m.cancelled ?? 1);
    const values = basketValues(m.sales, good, prices, rnd);
    // This month: up to now, with one order today. Before: the whole month, all delivered inside it.
    const until = current ? new Date(Math.max(+start, +now - 5 * HOUR)) : new Date(+end - 4 * DAY);
    const span = +until - +start;
    const off = new Set(Array.from({ length: m.cancelled ?? 1 }, (_, k) => Math.floor((total * (k + 1)) / ((m.cancelled ?? 1) + 2))));
    const fresh = current ? 11 : 6;
    for (let k = 0; k < total; k += 1) {
      const createdAt = current && k === total - 1 ? until : new Date(+start + (span * Math.min(0.985, (k + 0.2 + rnd() * 0.6) / total)));
      const status = off.has(k) ? 'reversed' : k >= total - (m.onWay ?? 0) ? 'pending' : 'available';
      const base = status === 'available' ? values.pop() : basketValues(900, 1, prices, rnd)[0];
      const isNew = known < people.length && rnd() < fresh / total;
      const buyer = people[isNew ? known++ : Math.floor(rnd() * known)];
      const deliveredAt = status === 'available' ? new Date(Math.min(+createdAt + (30 + rnd() * 30) * HOUR, +now - HOUR)) : null;
      rows.push({
        partner: partnerId, kind: 'order', order: newId(), buyer: buyer._id, via: pickWeighted(rnd()),
        base, rate: m.rate, boost: 0, amount: Math.round((base * m.rate) / 100), status,
        availableAt: deliveredAt, reversedAt: status === 'reversed' ? new Date(Math.min(+createdAt + DAY, +now)) : null, note: status === 'reversed' ? 'Order cancelled' : '',
        createdAt, updatedAt: createdAt,
        demo: { customer: buyer.name, order: null, orderStatus: { available: 'delivered', pending: 'shipped', reversed: 'cancelled' }[status], deliveredAt },
      });
    }
  });
  for (const r of rows) r.demo.order = r.order;
  return rows;
};

/** This month's visits, day by day. */
export const buildVisits = ({ partnerId, now = new Date(), seed = 7 }) => {
  const rnd = random(seed);
  const days = [];
  for (let at = +monthOf(now).start + 12 * HOUR; at < +now + 12 * HOUR && cairoDay(new Date(at)) <= cairoDay(now); at += DAY) days.push(cairoDay(new Date(at)));
  return Object.entries(VISITS).flatMap(([via, total]) => {
    const shares = days.map(() => 0.5 + rnd());
    const sum = shares.reduce((a, b) => a + b, 0);
    return days.map((day, i) => ({ partner: partnerId, day, via, count: Math.round((total * shares[i]) / sum), demo: true })).filter((v) => v.count);
  });
};

// ── Reading ──

const loadPartner = async (code) => {
  const user = await User.findOne({ referralCode: code });
  if (!user) throw new Error(`No account has the code ${code}`);
  if (!user.partner?.isPartner) throw new Error(`${code} is not an active partner`);
  return user;
};

const loadProducts = async () => {
  const list = await Product.find({ isActive: { $ne: false } }).select('slug name nameAr nameEn images price').lean();
  const find = (re) => list.find((p) => re.test(p.slug));
  const out = { sun: find(/oxxila.*sunscreen/), cleanser: find(/oxxila.*cleanser/), cream: find(/oxxila.*(hydrating|pore-refining)/), acne: find(/oxxila.*acne/), serum: find(/oxxila.*niacinamide/) };
  const missing = Object.keys(out).filter((k) => !out[k]);
  if (missing.length) throw new Error(`Products not found: ${missing.join(', ')}`);
  return out;
};

const SAMPLE_KEYS = Object.keys(CAMPAIGNS).filter((k) => CAMPAIGNS[k].sampleOnly);

/** What belongs to the sample data of this partner, as { Model: filter }. The only filters used to delete. */
const demoFilters = async (partnerId) => {
  const c = await PartnerCampaign.find({ seedKey: { $in: SAMPLE_KEYS } }).distinct('_id');
  // Sample orders count in the real challenges and campaigns too. What was won or joined since the sample data came
  // is taken back; the hourly count gives again any that real orders reached.
  const since = (await PartnerDemo.findOne({ partner: partnerId }).select('createdAt').lean())?.createdAt;
  const [entries, won] = await Promise.all([
    CampaignEntry.find({ partner: partnerId, $or: [{ demo: true }, { campaign: { $in: c } }, ...(since ? [{ createdAt: { $gte: since } }] : [])] }).distinct('_id'),
    ChallengeAward.find({ partner: partnerId, $or: [{ demo: true }, ...(since ? [{ createdAt: { $gte: since } }] : [])] }).select('challenge').lean(),
  ]);
  const awards = won.map((a) => a._id);
  const money = { partner: partnerId, $or: [{ demo: { $exists: true } }, { entry: { $in: entries } }, { award: { $in: awards } }] };
  // Corrections of those rows go with them.
  const corrected = await CommissionTransaction.find(money).distinct('_id');
  const wonIn = [...new Set(won.map((a) => String(a.challenge)))];
  return [
    [CommissionTransaction, { partner: partnerId, $or: [...money.$or, { reverses: { $in: corrected } }] }],
    [WithdrawalRequest, { partner: partnerId, demo: true }],
    [PartnerVisit, { partner: partnerId, demo: true }],
    [PartnerContent, { partner: partnerId, $or: [{ demo: true }, { 'task.item': { $in: entries } }] }],
    [PartnerGift, { partner: partnerId, demo: true }],
    [PartnerNotification, { partner: partnerId, $or: [{ demo: true }, { 'params.campaignId': { $in: c.map(String) } }, ...(since ? [{ type: 'challengeWon', 'params.challengeId': { $in: wonIn }, createdAt: { $gte: since } }] : [])] }],
    // A finished round this partner is in is written again from the real numbers the next time someone opens it.
    [ChallengeRound, { 'ranking.partner': partnerId }],
    [ChallengeAward, { _id: { $in: awards } }],
    [CampaignEntry, { _id: { $in: entries } }],
  ];
};

/** The starter challenges as they are now (the team may have edited or stopped some). */
const liveChallenges = () => PartnerChallenge.find({ seedKey: { $in: Object.keys(CHALLENGES) }, isActive: true, archivedAt: null }).sort({ sortOrder: 1 });

// ── Writing ──

const clearRows = async (partnerId) => {
  const counts = {};
  for (const [Model, filter] of await demoFilters(partnerId)) counts[Model.modelName] = (await Model.deleteMany(filter)).deletedCount;
  return counts;
};

/** Create or bring back one of ours by its key. Dates in the past need the driver: `createdAt` never changes in Mongoose. */
const upsertSeed = async (Model, seedKey, fields, createdAt) => {
  const found = await Model.findOne({ seedKey });
  const doc = found ?? new Model({ seedKey });
  doc.set(fields);
  await doc.save();
  await Model.collection.updateOne({ _id: doc._id }, { $set: { createdAt } });
  return doc;
};

const campaignFields = ({ sampleOnly: _s, reward, boost, ...rest }, products) => ({
  ...rest,
  coverImage: readyCover(rest),
  minTier: null,
  reward: { cash: reward.cash, bundle: reward.bundle.map((k) => ({ product: products[k]._id, qty: 1 })) },
  ...(boost ? { boost: { ...boost, products: boost.products.map((k) => products[k]._id), used: 0 } } : {}),
});

/** The starter content, open to every partner. One the team already has (open, edited or a draft) is left as it is. */
export const openStarter = async (now = new Date()) => {
  const at = (days) => new Date(+now + days * DAY);
  const products = await loadProducts();
  const dates = {
    sunscreen: { applyUntil: at(21), resultAt: at(23), shipAt: at(25) },
    routine: { applyUntil: at(28), resultAt: at(30), shipAt: at(32) },
    serumSales: { applyUntil: at(30), resultAt: at(31) },
    cleanserBoost: { startsAt: now, endsAt: at(60) },
  };
  const out = { opened: [], leftAlone: [] };
  const isTheirs = async (Model, seedKey) => Model.exists({ seedKey, demo: { $ne: true } });
  const everyone = { audience: 'all', partners: [], demo: false };
  for (const [key, c] of Object.entries(CAMPAIGNS)) {
    if (c.sampleOnly) continue;
    if (await isTheirs(PartnerCampaign, key)) { out.leftAlone.push(c.titleAr); continue; }
    await upsertSeed(PartnerCampaign, key, { ...campaignFields(c, products), ...everyone, resultSentAt: null, doneAt: null, openedAt: now, ...dates[key] }, now);
    out.opened.push(c.titleAr);
  }
  for (const [i, [key, c]] of Object.entries(CHALLENGES).entries()) {
    if (await isTheirs(PartnerChallenge, key)) { out.leftAlone.push(c.nameAr); continue; }
    await upsertSeed(PartnerChallenge, key, { ...c, ...everyone, isActive: true, archivedAt: null, sortOrder: i }, new Date(+now - 70 * DAY));
    out.opened.push(c.nameAr);
  }
  const settings = await LoyaltySettings.getSingleton();
  const tabs = ['campaigns', 'challenges', 'pr', 'deliveries', 'levels'];
  await LoyaltySettings.updateOne({ _id: settings._id }, { $set: { 'partnersHub.tiersEnabled': true, ...Object.fromEntries(tabs.map((t) => [`partnersHub.features.${t}`, 'all'])) } });
  // The products of these campaigns are held from the store stock, like any campaign the team opens.
  await syncPrStock();
  return out;
};

const writeCampaigns = async (user, products, now) => {
  const at = (days) => new Date(+now + days * DAY);
  const dates = {
    acneReel: { applyUntil: at(-12), resultAt: at(-10), shipAt: at(-8), openedAt: at(-20), resultSentAt: at(-10) },
    nightInvite: { applyUntil: at(8), resultAt: at(10), shipAt: at(12), openedAt: at(-2) },
    creamDone: { applyUntil: at(-52), resultAt: at(-50), shipAt: at(-48), openedAt: at(-60), resultSentAt: at(-50), doneAt: at(-34) },
  };
  const out = {};
  for (const key of SAMPLE_KEYS) {
    out[key] = await upsertSeed(PartnerCampaign, key, { ...campaignFields(CAMPAIGNS[key], products), audience: 'some', partners: [user._id], demo: true, ...dates[key] }, dates[key].openedAt);
  }
  return out;
};

/** Every prize the orders and posts above really reached, round by round, so the hourly count finds nothing new. */
const writeAwards = async (user, challenges, settings, now) => {
  const awards = [];
  const paid = [];
  for (const c of challenges) {
    for (let win = periodWindow(c, now); win && +win.end > +now - 70 * DAY; win = periodWindow(c, new Date(+win.start - 1))) {
      const count = await measure(user._id, c.metric, win.start, win.end, settings);
      c.levels.forEach((lv, level) => {
        if (count.live < lv.target) return;
        const at = new Date(Math.min(+win.end - 3 * HOUR, +now - 2 * HOUR));
        const done = count.delivered >= lv.target;
        const award = { _id: newId(), partner: user._id, challenge: c._id, periodKey: win.key, periodStart: win.start, periodEnd: win.end, level, target: lv.target, rewardType: lv.rewardType, value: lv.value, status: done ? 'confirmed' : 'pending', confirmedAt: done ? at : null, createdAt: at, updatedAt: at, demo: true };
        awards.push(award);
        if (done && lv.rewardType === 'cash') paid.push({ partner: user._id, demo: { customer: '' }, kind: 'challenge', amount: lv.value, status: 'available', award: award._id, availableAt: at, createdAt: at, updatedAt: at });
      });
    }
  }
  await ChallengeAward.insertMany(awards);
  await CommissionTransaction.insertMany(paid);
  return awards;
};

const writeWork = async (user, campaigns, products, now) => {
  const at = (days, hours = 0) => new Date(+now + days * DAY + hours * HOUR);
  const partner = user._id;
  const orders = [];
  const order = (kind, ref, keys, fields) => {
    const doc = {
      _id: newId(), pr: { kind, ref, partner }, orderStatus: 'delivered', deliveredAt: null, trackingNumber: null,
      items: keys.map((k) => { const p = products[k]; return { product: p._id, name: p.nameEn || p.name, nameEn: p.nameEn || p.name || '', nameAr: p.nameAr || '', image: p.images?.[0] ?? null, price: 0, quantity: 1 }; }),
      shippingAddress: { districtName: 'مدينة نصر', governorateName: 'القاهرة', phone: '01000000000' },
      ...fields,
    };
    orders.push(doc);
    return doc._id;
  };
  const { acneReel, nightInvite, creamDone } = campaigns;

  // Posts. Links open the brand's own pages.
  const post = (n, platform, format, status, days, extra = {}) => ({
    _id: newId(), partner, platform, format, status, source: 'partner_link', demo: true,
    url: `https://www.${platform === 'tiktok' ? 'tiktok.com/@oxxila.pharma' : `${platform}.com/oxxila.pharma`}/?demo=${n}`,
    postedAt: at(days), createdAt: at(days, 3), updatedAt: at(days, 3), task: { kind: 'none' }, match: 'none',
    file: { state: 'not_needed' }, review: ['approved', 'changes'].includes(status) ? { at: at(Math.min(days + 1, 0), -1), note: '' } : {},
    ...extra,
  });
  const creamEntry = newId();
  const month = monthOf(now);
  const inMonth = (days) => Math.max(days, (+month.start - +now) / DAY + 0.2);
  const creamReel = post(1, 'instagram', 'reel', 'approved', -36, { task: { kind: 'campaign', ref: creamDone._id, item: creamEntry }, match: 'confirmed', stats: { views: 18400, likes: 1260, comments: 84, saves: 310 }, review: { at: at(-34), note: '' } });
  const posts = [
    creamReel,
    post(2, 'instagram', 'reel', 'approved', inMonth(-15), { stats: { views: 9200, likes: 640, comments: 41, saves: 150 } }),
    post(3, 'instagram', 'story', 'approved', inMonth(-11), { stats: { views: 2100, replies: 18 } }),
    post(4, 'facebook', 'post', 'approved', inMonth(-7), { stats: { reach: 3400, likes: 190, comments: 22 } }),
    post(5, 'tiktok', 'reel', 'in_review', -1),
    post(6, 'instagram', 'post', 'changes', -3, { review: { at: at(-2), note: 'الصورة حلوة جدًا. ضيف كلمة «إعلان» في أول الكابشن وابعته تاني.' } }),
  ];
  await PartnerContent.insertMany(posts);

  // Campaigns: one to deliver, one invitation, one finished and paid.
  const deliver = (state, extra) => ({ anyOf: ['reel'], count: 1, items: [], state, ...extra });
  const entries = [
    {
      campaign: acneReel._id, partner, source: 'applied', status: 'accepted', decision: 'accepted',
      pitch: 'هصوّر روتيني الصبح قبل الشغل، وأوري إن القوام خفيف على البشرة.',
      appliedAt: at(-15), resultSentAt: at(-10), acceptedAt: at(-10), receivedAt: at(-2), deliverBy: at(5),
      order: order('campaign', acneReel._id, ['acne'], { deliveredAt: at(-2), createdAt: at(-9), trackingNumber: 'DEMO-1001' }),
      delivery: deliver('due', { deliverBy: at(5), remindedAt: now }), createdAt: at(-15), updatedAt: at(-2), demo: true,
    },
    {
      campaign: nightInvite._id, partner, source: 'invited', status: 'invited',
      invite: { message: 'شوفنا ريل كريم الترطيب بتاعك وعجبنا أسلوبك، وعايزينك معانا في الحملة دي.', reservedUntil: at(4) },
      createdAt: at(-1), updatedAt: at(-1), demo: true,
    },
    {
      _id: creamEntry, campaign: creamDone._id, partner, source: 'applied', status: 'done', decision: 'accepted',
      pitch: 'أسبوع مع الكريم، ورأيي بصراحة في الآخر.',
      appliedAt: at(-55), resultSentAt: at(-50), acceptedAt: at(-50), receivedAt: at(-45), deliverBy: at(-35), doneAt: at(-34),
      order: order('campaign', creamDone._id, ['cream'], { deliveredAt: at(-45), createdAt: at(-49), trackingNumber: 'DEMO-1000' }),
      delivery: deliver('done', { items: [creamReel._id], deliverBy: at(-35), doneAt: at(-34), onTime: true }), createdAt: at(-55), updatedAt: at(-34), demo: true,
    },
  ];
  const award = newId();
  entries[2].award = award;
  await CampaignEntry.insertMany(entries);
  await CommissionTransaction.create({ _id: award, partner, demo: { customer: '' }, kind: 'campaign', amount: creamDone.reward.cash, status: 'available', availableAt: at(-34), campaign: creamDone._id, entry: creamEntry, createdAt: at(-34), updatedAt: at(-34) });

  // Gifts: one waiting for a yes, one on its way.
  const onWay = newId();
  const gifts = [
    { _id: newId(), partner, items: [{ product: products.serum._id, qty: 1 }], message: 'شكرًا على شغلك الشهر ده. جرّب السيروم وقولنا رأيك.', status: 'waiting_address', demo: true, createdAt: at(-1), updatedAt: at(-1) },
    { _id: onWay, partner, items: [{ product: products.cleanser._id, qty: 1 }], message: 'هدية المستوى الدهبي', status: 'ordered', demo: true, order: order('gift', onWay, ['cleanser'], { orderStatus: 'out_for_delivery', createdAt: at(-3), trackingNumber: 'DEMO-1002' }), createdAt: at(-4), updatedAt: at(-3) },
  ];
  await PartnerGift.insertMany(gifts);
  await PartnerDemo.updateOne({ partner }, { $set: { orders } });
  return { posts, entries, gifts, orders };
};

const METHOD = { type: 'wallet', account: '01000000000', holderName: 'حساب تجريبي', bankName: '', provider: 'Vodafone Cash' };

const writeWithdrawals = async (user, now) => {
  const months = [monthOf(now)];
  for (let i = 0; i < 3; i += 1) months.unshift(monthOf(new Date(+months[0].start - 1)));
  const amounts = [2500, 2700, 4300, 5900];
  const rows = months.map(({ start }, i) => {
    const createdAt = new Date(Math.min(+start + (30 + i * 5) * HOUR, +now - 4 * DAY));
    const paidAt = new Date(+createdAt + 2 * DAY);
    return { partner: user._id, amount: amounts[i], method: METHOD, status: 'paid', reference: `DEMO-${5101 + i}`, approvedAt: new Date(+createdAt + DAY), paidAt, createdAt, updatedAt: paidAt, demo: true };
  });
  const asked = new Date(+now - 26 * HOUR);
  rows.push({ partner: user._id, amount: 3000, method: METHOD, status: 'pending', createdAt: asked, updatedAt: asked, demo: true });
  await WithdrawalRequest.insertMany(rows);
  return rows;
};

const writeNotices = async (user, { campaigns, challenges, awards, work, withdrawals }, now) => {
  const ago = (days, hours = 0) => new Date(+now - days * DAY - hours * HOUR);
  const title = (c) => ({ campaignId: String(c._id), titleAr: c.titleAr, titleEn: c.titleEn });
  const row = (type, createdAt, params, read = true) => ({ partner: user._id, type, params, createdAt, readAt: read ? new Date(+createdAt + 2 * HOUR) : null, demo: true });
  const rows = [
    row('campaignInvite', ago(1), { ...title(campaigns.nightInvite), reservedUntil: work.entries[1].invite.reservedUntil }, false),
    row('giftSent', ago(1, 1), { giftId: String(work.gifts[0]._id), items: [{ nameAr: 'سيروم النياسيناميد', nameEn: 'Niacinamide serum' }] }, false),
    row('contentChanges', ago(2), { format: work.posts[5].format, note: work.posts[5].review.note }),
    row('productShipped', ago(2, 6), { orderId: String(work.orders[2]._id), trackingNo: 'DEMO-1002' }),
    row('withdrawalPaid', withdrawals[3].paidAt, { amount: withdrawals[3].amount, reference: withdrawals[3].reference }),
    row('contentApproved', work.posts[3].review.at, { format: work.posts[3].format }),
    row('campaignResult', ago(10), { ...title(campaigns.acneReel), result: 'accepted' }),
    row('campaignPaid', ago(34), { ...title(campaigns.creamDone), amount: campaigns.creamDone.reward.cash }),
  ];
  const last = [...awards].filter((a) => a.rewardType === 'cash').sort((a, b) => +b.createdAt - +a.createdAt)[0];
  if (last) {
    const c = challenges.find((x) => String(x._id) === String(last.challenge));
    rows.push(row('challengeWon', last.createdAt, { challengeId: String(c._id), nameAr: c.nameAr, nameEn: c.nameEn, period: c.period, level: last.level, levelCount: c.levels.length, rewardType: last.rewardType, value: last.value }));
  }
  for (const m of MESSAGES) rows.push(row('message', ago(m.daysAgo, 4), { ...personalize(m, user), button: m.button, important: false }, m.read));
  await PartnerNotification.insertMany(rows);
  return rows;
};

const TIER_FIELDS = ['tier', 'tierFrom', 'tierSince', 'tierKeptUntil', 'tierWarnedFor', 'tierSeenAt', 'challengeSeenAt'];

/** Only what is still closed, and only for this partner. */
const openFeatures = async (user) => {
  const settings = await LoyaltySettings.getSingleton();
  const set = { 'partnersHub.tiersEnabled': true };
  for (const tab of ['campaigns', 'challenges', 'pr', 'deliveries', 'levels']) if ((settings.partnersHub?.features?.[tab] ?? 'closed') === 'closed') set[`partnersHub.features.${tab}`] = 'pilot';
  await LoyaltySettings.updateOne({ _id: settings._id }, { $set: set, $addToSet: { 'partnersHub.pilotPartners': user._id } });
  return set;
};

const syncDiscount = async (userId) => applyPartnerDiscount(await User.findById(userId).select('partner referralCoupon codeDiscount').lean(), await getPartnerSettings());

export const add = async (code, now = new Date()) => {
  const [user, products] = await Promise.all([loadPartner(code), loadProducts()]);
  // The first time only: what to put back at the end.
  const p = user.partner.toObject();
  const addMethod = !p.payoutMethods?.length;
  const before = { ...Object.fromEntries(TIER_FIELDS.map((k) => [k, p[k] ?? null])), methodAdded: addMethod };
  await PartnerDemo.updateOne({ partner: user._id }, { $setOnInsert: { before, orders: [] } }, { upsert: true });
  await clearRows(user._id);
  const features = await openFeatures(user);
  const settings = await getPartnerSettings();

  const rows = buildOrders({ partnerId: user._id, prices: Object.values(products).map((x) => x.price), now });
  await CommissionTransaction.insertMany(rows);
  await PartnerVisit.insertMany(buildVisits({ partnerId: user._id, now }));
  const campaigns = await writeCampaigns(user, products, now);
  const work = await writeWork(user, campaigns, products, now);
  const challenges = await liveChallenges();
  const awards = await writeAwards(user, challenges, settings, now);
  const withdrawals = await writeWithdrawals(user, now);
  const notices = await writeNotices(user, { campaigns, challenges, awards, work, withdrawals }, now);
  const goldSince = new Date(+monthOf(new Date(+monthOf(now).start - 32 * DAY)).start + 20 * DAY);
  await User.updateOne(
    { _id: user._id },
    {
      $set: { 'partner.tier': 'gold', 'partner.tierFrom': 'silver', 'partner.tierSince': goldSince, 'partner.tierKeptUntil': endOfNextMonth(now), 'partner.tierWarnedFor': null, 'partner.tierSeenAt': now, 'partner.challengeSeenAt': now },
      ...(addMethod ? { $push: { 'partner.payoutMethods': { ...METHOD, addedAt: now } } } : {}),
    },
    { timestamps: false }
  );
  await syncDiscount(user._id);
  return { orders: rows.length, awards: awards.length, withdrawals: withdrawals.length, notices: notices.length, posts: work.posts.length, entries: work.entries.length, gifts: work.gifts.length, features };
};

export const remove = async (code) => {
  const user = await User.findOne({ referralCode: code });
  if (!user) throw new Error(`No account has the code ${code}`);
  const demo = await PartnerDemo.findOne({ partner: user._id }).lean();
  if (!demo) throw new Error(`${code} has no sample data`);
  const counts = await clearRows(user._id);
  await PartnerCampaign.deleteMany({ seedKey: { $in: SAMPLE_KEYS }, demo: true });
  const { methodAdded, ...tier } = demo.before;
  await User.updateOne(
    { _id: user._id },
    { $set: Object.fromEntries(Object.entries(tier).map(([k, v]) => [`partner.${k}`, v ?? (k === 'tier' ? 'basic' : null)])), ...(methodAdded ? { $pull: { 'partner.payoutMethods': { account: METHOD.account, holderName: METHOD.holderName } } } : {}) },
    { timestamps: false }
  );
  await PartnerDemo.deleteOne({ _id: demo._id });
  await syncDiscount(user._id);
  return counts;
};

export const dry = async (code, now = new Date()) => {
  const [user, products, challenges, settings, existing] = await Promise.all([loadPartner(code), loadProducts(), liveChallenges(), getPartnerSettings(), PartnerDemo.exists({ partner: (await loadPartner(code))._id })]);
  const rows = buildOrders({ partnerId: user._id, prices: Object.values(products).map((x) => x.price), now });
  const month = monthOf(now);
  const mine = rows.filter((r) => r.createdAt >= month.start);
  const filters = await demoFilters(user._id);
  return {
    partner: { code, tier: user.partner.tier, rateMode: user.partner.rateMode, ownRate: user.partner.commissionRate, payoutMethods: user.partner.payoutMethods.length, address: Boolean(user.partner.prAddress) },
    alreadyLoaded: Boolean(existing),
    challenges: challenges.map((c) => c.nameAr),
    products: Object.fromEntries(Object.entries(products).map(([k, x]) => [k, `${x.nameEn || x.name} (${x.price})`])),
    orders: { all: rows.length, thisMonth: mine.length, deliveredSales: roundMoney(mine.filter((r) => r.status === 'available').reduce((n, r) => n + r.base, 0)) },
    settings: { tiersEnabled: settings.partnersHub?.tiersEnabled, features: settings.partnersHub?.features, tiers: settings.partnerTiers.map((t) => `${t.key} ${t.commissionRate}% from ${t.minMonthlySales}`), minWithdrawal: settings.partnerMinWithdrawal },
    toReplace: Object.fromEntries(await Promise.all(filters.map(async ([Model, filter]) => [Model.modelName, await Model.countDocuments(filter)]))),
  };
};

// ── Command line ──

const main = async () => {
  const command = process.argv[2];
  const at = process.argv.indexOf('--code');
  const code = at > 0 ? process.argv[at + 1]?.toUpperCase() : null;
  const run = { starter: () => openStarter(), dry, add, refresh: add, remove }[command];
  if (!run || (!code && command !== 'starter')) throw new Error('Use: node src/scripts/partnerDemo.js starter | dry|add|refresh|remove --code CODE');
  const { default: databaseConnection } = await import('../config/db.js');
  await databaseConnection();
  try {
    if (command === 'refresh' && !(await PartnerDemo.exists({ partner: (await loadPartner(code))._id }))) throw new Error(`${code} has no sample data yet: use add`);
    console.log(JSON.stringify(await run(code), null, 2));
  } finally {
    await mongoose.disconnect();
  }
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
