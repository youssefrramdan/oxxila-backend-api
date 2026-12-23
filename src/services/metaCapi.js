// src/services/metaCapi.js: sends store events to Meta from the server (Conversions API). The browser
// pixel sends the same event with the same id, and Meta counts the pair once. Without
// META_CAPI_TOKEN in the environment nothing is sent.
import crypto from 'node:crypto';
import Product from '../models/Product.js';
import SiteSettings from '../models/SiteSettings.js';
import User from '../models/User.js';
import logger from '../config/logger.js';
import { normalizePhone } from '../utils/phoneNumber.js';
import { pageUrl } from './seo/site.js';

const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v24.0';
const RETRY_MS = [2_000, 15_000];

export const capiReady = () => Boolean(process.env.META_CAPI_TOKEN?.trim());

/** Same id in the browser (lib/tracking.ts), so the purchase is counted once. */
export const purchaseEventId = (orderId) => `purchase.${orderId}`;

const hash = (value) => (value ? crypto.createHash('sha256').update(value).digest('hex') : undefined);
const plain = (value) => String(value ?? '').trim().toLowerCase();

/** Digits with the country code, as Meta matches phones: 01012345678 → 201012345678. */
const phoneForMeta = (value) => {
  const phone = normalizePhone(value);
  return phone.startsWith('0') ? `20${phone.slice(1)}` : phone.replace(/\D/g, '');
};

const BROWSER_ID = /^fb\.\d\.\d+\.[\w-]{1,500}$/;
const browserId = (value) => (typeof value === 'string' && BROWSER_ID.test(value) ? value : undefined);

/** What ties a server event to the visitor's browser. `ad` is { fbp, fbc } from the storefront. */
export const adClientOf = (req, ad = req.body?.ad) => ({
  fbp: browserId(ad?.fbp),
  fbc: browserId(ad?.fbc),
  ip: req.ip,
  ua: String(req.get('user-agent') ?? '').slice(0, 500),
});

/** Personal details leave the server hashed only. */
export const userData = ({ fbp, fbc, ip, ua } = {}, { email, phone, name, city, userId } = {}) => {
  const [first, ...rest] = plain(name).split(/\s+/);
  const data = {
    client_ip_address: ip,
    client_user_agent: ua,
    fbp,
    fbc,
    em: hash(plain(email)),
    ph: hash(phoneForMeta(phone)),
    fn: hash(first),
    ln: hash(rest.join(' ')),
    ct: hash(plain(city).replace(/\s+/g, '')),
    country: phone ? hash('eg') : undefined,
    external_id: hash(userId ? String(userId) : ''),
  };
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value));
};

/** Ids as the Meta catalogue knows them; the product id unless the dashboard set another. */
const catalogIds = async (productIds) => {
  const rows = await Product.find({ _id: { $in: productIds }, catalogId: { $nin: ['', null] } }).select('catalogId').lean();
  const own = new Map(rows.map((row) => [String(row._id), row.catalogId]));
  return (id) => own.get(String(id)) ?? String(id);
};

/** @param lines [{ product, quantity, price? }] */
export const customData = (lines, value, idOf, orderId) => ({
  currency: 'EGP',
  value,
  content_type: 'product',
  content_ids: lines.map((line) => idOf(line.product)),
  contents: lines.map((line) => ({
    id: idOf(line.product),
    quantity: line.quantity,
    ...(line.price == null ? {} : { item_price: line.price }),
  })),
  num_items: lines.reduce((sum, line) => sum + line.quantity, 0),
  ...(orderId ? { order_id: String(orderId) } : {}),
});

const post = async (event) => {
  const { tracking } = await SiteSettings.getSingleton();
  if (!capiReady() || tracking?.metaPixelEnabled === false || !tracking?.metaPixelId) return;
  const body = JSON.stringify({
    data: [event],
    ...(tracking.metaTestEventCode ? { test_event_code: tracking.metaTestEventCode } : {}),
  });

  for (let attempt = 0; ; attempt += 1) {
    let failure;
    let retry = true;
    try {
      const response = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${tracking.metaPixelId}/events`, {
        method: 'POST',
        // The token goes in a header, so it never lands in a logged address.
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.META_CAPI_TOKEN.trim()}` },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return;
      const { error } = await response.json().catch(() => ({}));
      failure = `${response.status} ${error?.message ?? ''}`.trim();
      retry = response.status >= 500 || response.status === 429 || Boolean(error?.is_transient);
    } catch (error) {
      failure = error.message;
    }
    if (!retry || attempt >= RETRY_MS.length) {
      logger.error(`Meta event ${event.event_name} (${event.event_id}) was not sent: ${failure}`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS[attempt]));
  }
};

/** Browsing events the storefront passes on: ViewContent, AddToCart, InitiateCheckout. */
export const sendStoreEvent = async ({ name, eventId, url, lines, value, client }) => {
  if (!capiReady()) return;
  try {
    await post({
      event_name: name,
      event_id: eventId,
      event_time: Math.floor(Date.now() / 1000),
      action_source: 'website',
      event_source_url: url,
      user_data: userData(client),
      custom_data: customData(lines, value, await catalogIds(lines.map((line) => line.product))),
    });
  } catch (error) {
    logger.error(`Meta event ${name} failed: ${error.message}`);
  }
};

/** One Purchase per order placed on the website: at once for cash, after the payment for cards. */
export const sendPurchase = async (order, client) => {
  if (!capiReady()) return;
  try {
    const user = order.user ? await User.findById(order.user).select('name email').lean() : null;
    const address = order.shippingAddress ?? {};
    await post({
      event_name: 'Purchase',
      event_id: purchaseEventId(order._id),
      event_time: Math.floor(new Date(order.createdAt ?? Date.now()).getTime() / 1000),
      action_source: 'website',
      event_source_url: pageUrl('/checkout/confirmation', order.locale),
      user_data: userData(client, {
        email: user?.email ?? order.guest?.email,
        name: user?.name ?? order.customerName,
        phone: address.phone,
        city: address.districtName || address.governorateName,
        userId: order.user,
      }),
      custom_data: customData(order.items, order.totalPrice, await catalogIds(order.items.map((item) => item.product)), order._id),
    });
  } catch (error) {
    logger.error(`Meta purchase event failed for order ${order._id}: ${error.message}`);
  }
};
