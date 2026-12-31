// src/services/reviewRequests.js
//
// A week after delivery the customer is asked once, by email, what they think of each product. Everyone is asked the
// same way, whether they are likely to be happy or not, and nothing is offered in return: asking only happy customers
// or paying for reviews is against Google's rules and the law in several countries.
import logger from '../config/logger.js';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import ReturnRequest from '../models/ReturnRequest.js';
import Review from '../models/Review.js';
import User from '../models/User.js';
import sendEmail from '../utils/email.js';
import { cleanEmail, emailProblem } from '../utils/emailAddress.js';
import reviewRequestTemplate from '../utils/emailTemplates/reviewRequestTemplate.js';
import { clientBaseUrl } from '../utils/loyalty.js';

const DAY = 24 * 60 * 60 * 1000;
/** Long enough to have tried it. */
export const ASK_AFTER_DAYS = 7;
/** Later than this nobody is asked, so old orders never get a surprise email. */
export const ASK_UNTIL_DAYS = 14;
const MAX_ATTEMPTS = 3;
const RETRY_AFTER = 60 * 60 * 1000;
const OPEN_RETURN = ['pending', 'approved', 'picked_up', 'received'];

/** The product page with the review form open. */
export const reviewUrl = (slug, locale) => `${clientBaseUrl()}${locale === 'en' ? '/en' : ''}/products/${encodeURIComponent(slug)}?review=1`;

/** Orders to ask about now. Gifts to partners and test orders are not purchases. */
export const dueFilter = (now, openReturns = []) => ({
  orderStatus: 'delivered',
  deliveredAt: { $gt: new Date(+now - ASK_UNTIL_DAYS * DAY), $lte: new Date(+now - ASK_AFTER_DAYS * DAY) },
  pr: null,
  isTestSeed: { $ne: true },
  _id: { $nin: openReturns },
  'reviewRequest.result': null,
  $or: [{ 'reviewRequest.nextAt': null }, { 'reviewRequest.nextAt': { $lte: now } }],
});

/**
 * Who to write to and about what, or why nobody is written to.
 * A partner earns from sales and the team works here, so neither is asked for a public opinion.
 */
export const planRequest = ({ order, user, products, reviewed, asked }) => {
  if (user && (user.active === false || user.role === 'admin' || user.partner?.isPartner)) return { skip: 'not_a_customer' };
  const to = cleanEmail(user?.email ?? order.guest?.email);
  if (emailProblem(to)) return { skip: 'no_email' };
  const done = new Set([...reviewed, ...asked].map(String));
  const byId = new Map(products.map((p) => [String(p._id), p]));
  const items = [];
  for (const item of order.items) {
    const id = String(item.product);
    const product = byId.get(id);
    if (done.has(id) || !product?.isActive || !product.slug) continue;
    done.add(id);
    items.push({ name: item.name, nameAr: item.nameAr, nameEn: item.nameEn, image: item.image, url: reviewUrl(product.slug, order.locale) });
  }
  return items.length ? { to, items } : { skip: 'nothing_to_review' };
};

const loadPlan = async (order) => {
  const ids = order.items.map((i) => i.product);
  const mine = order.user ? { user: order.user } : { 'guest.email': order.guest?.email };
  const canAsk = Boolean(order.user || order.guest?.email);
  const [user, products, reviewed, earlier] = await Promise.all([
    order.user ? User.findById(order.user).select('name email role active partner.isPartner').lean() : null,
    Product.find({ _id: { $in: ids } }).select('slug isActive').lean(),
    order.user ? Review.distinct('product', { user: order.user, product: { $in: ids } }) : [],
    canAsk ? Order.find({ ...mine, _id: { $ne: order._id }, 'reviewRequest.result': 'sent' }).select('items.product').lean() : [],
  ]);
  const asked = earlier.flatMap((o) => o.items.map((i) => i.product));
  return { user, ...planRequest({ order, user, products, reviewed, asked }) };
};

/**
 * Send at most one request, and say whether one went out. The order is marked before the email leaves, so a restart in
 * between loses that one request instead of sending it twice.
 */
export const sendNextReviewRequest = async (now = new Date(), send = sendEmail) => {
  const openReturns = await ReturnRequest.distinct('order', { refundStatus: { $in: OPEN_RETURN } });
  for (;;) {
    const order = await Order.findOneAndUpdate(
      dueFilter(now, openReturns),
      { $set: { 'reviewRequest.result': 'sending', 'reviewRequest.at': now }, $inc: { 'reviewRequest.attempts': 1 } },
      { sort: { deliveredAt: 1 }, returnDocument: 'after', timestamps: false }
    ).select('+reviewRequest').lean();
    if (!order) return false;

    const mark = (set) => Order.updateOne({ _id: order._id }, { $set: set }, { timestamps: false });
    try {
      const { user, skip, to, items } = await loadPlan(order);
      if (skip) {
        await mark({ 'reviewRequest.result': skip });
        continue;
      }
      const mail = reviewRequestTemplate({
        locale: order.locale,
        name: user?.name || order.customerName || '',
        orderId: order._id,
        items,
        needsAccount: !order.user,
      });
      await send({ email: to, ...mail, replyTo: 'info@oxxilapharma.com' });
      await mark({ 'reviewRequest.result': 'sent' }).catch((error) => logger.error(`Review request for order ${order._id} went out but was not marked: ${error.message}`));
      return true;
    } catch (error) {
      const again = order.reviewRequest.attempts < MAX_ATTEMPTS && !(error?.responseCode >= 500 && error?.code !== 'EAUTH');
      await mark(again ? { 'reviewRequest.result': null, 'reviewRequest.nextAt': new Date(+now + RETRY_AFTER) } : { 'reviewRequest.result': 'failed' });
      logger.error(`Review request for order ${order._id} not sent: ${error.message}`);
      return false;
    }
  }
};
