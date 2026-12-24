// src/controllers/payment.controller.js
import crypto from 'crypto';
import Stripe from 'stripe';
import asyncHandler from 'express-async-handler';
import { attributionOf } from '../services/partners/attribution.js';
import PaymentSession from '../models/PaymentSession.js';
import Order from '../models/Order.js';
import ApiError from '../utils/apiError.js';
import { adClientOf } from '../services/metaCapi.js';
import sendResponse from '../utils/apiResponse.js';
import { handleBostaWebhookPayload } from './orderShipping.controller.js';
import {
  appendUserAddress,
  fulfillCheckout,
  prepareCheckoutFromCart,
  prepareGuestOrder,
  resolveCheckoutAddressInput,
  syncOrderRefundedFromStripe,
  toMinorUnits,
} from './order.controller.js';
import PaymentGateway from '../models/PaymentGateway.js';
import logger from '../config/logger.js';
import { takeStock } from '../utils/stock.js';
import { STOCK_HOLD_MS, consumeHold, releaseHold, releaseGuestHolds, releaseUserHolds } from '../utils/stockHolds.js';
import { guestKey, isGuestKey } from '../utils/guestAccess.js';
import { normalizePhone } from '../utils/phoneNumber.js';

// How long a PaymentSession stays valid before checkout fulfillment is rejected
const PAYMENT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
// Statuses that may start (or re-enter) fulfillment — includes `failed` so a later success can recover
const LOCKABLE_STATUSES = ['pending', 'failed'];
// Brief wait when another callback is mid-fulfillment (Paymob POST + GET race)
const PROCESSING_WAIT_MS = 200;
const PROCESSING_WAIT_ATTEMPTS = 8;
// Paymob Flash / Unified Checkout host (Egypt). Override for other regions.
const PAYMOB_HOST = (process.env.PAYMOB_BASE_URL || 'https://accept.paymob.com').replace(/\/$/, '');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Standard 404 for a missing payment session. */
const sessionNotFound = (id) => new ApiError(`No payment session found with id: ${id}`, 404);

/** Normalize a Stripe payment_intent field (string or expanded object) to an id. */
const paymentIntentId = (value) => (typeof value === 'string' ? value : value?.id) ?? null;

/** Coerce Paymob redirect query bools that arrive as strings. */
const parseBool = (value) => {
  if (value === true || value === false) return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return Boolean(value);
};

// ── Payment session ──

/** Patch PaymentSession status (+ optional extra fields). */
const updateSessionStatus = (id, status, extra = {}) =>
  PaymentSession.updateOne({ _id: id }, { status, ...extra });

/** Load session and assert provider (+ optional amount) match before fulfilling. */
const assertPaymentSessionForFulfillment = async (paymentSessionId, { provider, amountCents }) => {
  const session = await PaymentSession.findById(paymentSessionId);
  if (!session) throw sessionNotFound(paymentSessionId);
  if (session.provider !== provider) throw new ApiError('Payment session provider mismatch', 400);

  if (amountCents != null) {
    const expected = toMinorUnits(session.totalPrice);
    if (!Number.isFinite(amountCents) || amountCents !== expected) {
      throw new ApiError('Payment amount does not match session total', 400);
    }
  }

  return session;
};

/** Return the already-created order when session is completed (idempotent path). */
const getCompletedOrder = (session) =>
  session.status === 'completed' && session.order ? Order.findById(session.order) : null;

/** If another callback holds `processing`, wait briefly for `completed` + order. */
const waitForConcurrentFulfillment = async (paymentSessionId) => {
  for (let i = 0; i < PROCESSING_WAIT_ATTEMPTS; i++) {
    await sleep(PROCESSING_WAIT_MS);
    const session = await PaymentSession.findById(paymentSessionId);
    if (!session) return null;
    const completed = await getCompletedOrder(session);
    if (completed) return completed;
    if (session.status !== 'processing') return null;
  }
  return null;
};

/** Lock session, create paid order via fulfillCheckout, mark session completed. */
const fulfillPaymentSession = async (paymentSessionId, paymentReference) => {
  const existing = await PaymentSession.findById(paymentSessionId);
  if (!existing) throw sessionNotFound(paymentSessionId);

  const completed = await getCompletedOrder(existing);
  if (completed) return completed;

  if (existing.status === 'expired' || existing.expiresAt < new Date()) {
    if (existing.status !== 'expired') await updateSessionStatus(paymentSessionId, 'expired');
    throw new ApiError('Payment session has expired', 400);
  }

  const locked = await PaymentSession.findOneAndUpdate(
    { _id: paymentSessionId, status: { $in: LOCKABLE_STATUSES } },
    { status: 'processing' },
    { returnDocument: 'after' }
  );

  if (!locked) {
    const again = await PaymentSession.findById(paymentSessionId);
    const retry = again ? await getCompletedOrder(again) : null;
    if (retry) return retry;

    // Paymob often fires POST webhook and GET redirect together — wait for the winner
    if (again?.status === 'processing') {
      const concurrent = await waitForConcurrentFulfillment(paymentSessionId);
      if (concurrent) return concurrent;
    }

    throw new ApiError('Payment session is not available for fulfillment', 409);
  }

  // Normally the stock was set aside when the shopper started paying. If they paid after the
  // hold ran out, fulfillCheckout takes stock now — and may find the item sold out meanwhile.
  const held = await consumeHold(paymentSessionId);
  try {
    const order = await fulfillCheckout(
      { ...locked.toObject(), userId: locked.user, orderItems: locked.items, shipping: locked.shipping },
      { method: 'card', status: 'paid', provider: locked.provider, reference: paymentReference },
      // The card is already charged: never refuse over the coupon's last use.
      { stockAlreadyTaken: held, strictCoupon: false }
    );

    await updateSessionStatus(paymentSessionId, 'completed', { order: order._id, adClient: null });
    return order;
  } catch (err) {
    if (held) {
      // Keep the set-aside stock with the session so a retry (or the sweeper) handles it.
      await PaymentSession.updateOne({ _id: paymentSessionId }, { stockReserved: true });
    }
    if (!held && err?.code === 'OUT_OF_STOCK') {
      await refundSoldOutPayment(locked, paymentReference, err);
      return null;
    }
    await PaymentSession.updateOne({ _id: paymentSessionId, status: 'processing' }, { status: 'pending' });
    throw err;
  }
};

/**
 * Paid after the stock hold ran out and the item sold out meanwhile: send the money back
 * straight away and mark the session, so the payment page can say what happened.
 */
const refundSoldOutPayment = async (session, paymentReference, cause) => {
  let refundReference = null;
  try {
    if (session.provider === 'stripe') {
      const paymentIntent = await resolveStripePaymentIntentId(paymentReference);
      refundReference = (await createStripeRefund({ paymentIntentId: paymentIntent })).id ?? null;
    } else {
      const refund = await createPaymobRefund({
        transactionId: paymentReference,
        amountCents: toMinorUnits(session.totalPrice),
      });
      refundReference = refund?.id ? String(refund.id) : null;
    }
  } catch (err) {
    // Money is still with us: leave the session failed + flagged so an admin refunds by hand.
    logger.error(`Sold-out refund FAILED for payment session ${session._id} (${paymentReference}): ${err.message}`);
    await updateSessionStatus(session._id, 'failed', { refundReason: 'out_of_stock_refund_failed' });
    return;
  }
  logger.warn(`Payment session ${session._id} paid after stock ran out — refunded (${cause?.details?.name ?? ''})`);
  await updateSessionStatus(session._id, 'refunded', {
    refundReason: 'out_of_stock',
    refundReference,
  });
};

/** Shape a new PaymentSession document from prepareCheckoutFromCart output. */
const buildPaymentSessionDoc = (userId, provider, checkout, locale, attribution) => ({
  user: userId,
  ...(checkout.guest ? { guest: checkout.guest, customerName: checkout.customerName } : {}),
  locale: locale === 'en' ? 'en' : 'ar',
  items: checkout.orderItems,
  shippingAddress: checkout.shippingAddress,
  shipping: checkout.shipping,
  subtotal: checkout.subtotal,
  shippingPrice: checkout.shippingPrice,
  discountAmount: checkout.discountAmount,
  storeCreditApplied: checkout.storeCreditApplied,
  totalPrice: checkout.totalPrice,
  couponCode: checkout.couponCode,
  couponId: checkout.couponId,
  couponDiscountAmount: checkout.couponDiscountAmount ?? null,
  promotionDiscountAmount: checkout.promotionDiscountAmount ?? null,
  couponSource: checkout.couponSource ?? null,
  couponOwner: checkout.couponOwner ?? null,
  couponVia: attribution?.via ?? null,
  attribution,
  provider,
  providerSessionId: 'pending',
  status: 'pending',
  expiresAt: new Date(Date.now() + PAYMENT_SESSION_TTL_MS),
});

// ── Stripe ──

// Lazily initialized Stripe SDK client
let stripe;

/** Return a configured Stripe client (or 503 if unset). */
const getStripe = () => {
  if (!process.env.STRIPE_SECRET_KEY) throw new ApiError('Stripe is not configured', 503);
  if (!stripe) stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  return stripe;
};

/** Create a Stripe Checkout Session for the given PaymentSession total. */
const createStripeCheckoutSession = async ({ paymentSessionId, totalPrice, userEmail }) => {
  const successUrl = process.env.STRIPE_SUCCESS_URL;
  const cancelUrl = process.env.STRIPE_CANCEL_URL;
  if (!successUrl || !cancelUrl) throw new ApiError('Stripe redirect URLs are not configured', 503);

  const session = await getStripe().checkout.sessions.create({
    mode: 'payment',
    ...(userEmail ? { customer_email: userEmail } : {}),
    line_items: [
      {
        price_data: {
          currency: (process.env.STRIPE_CURRENCY || 'egp').toLowerCase(),
          product_data: { name: 'Oxxila order' },
          unit_amount: toMinorUnits(totalPrice),
        },
        quantity: 1,
      },
    ],
    metadata: { paymentSessionId },
    // Same life as the stock hold, so a shopper can't pay long after their item was given back.
    expires_at: Math.floor((Date.now() + STOCK_HOLD_MS) / 1000),
    success_url: `${successUrl}?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: cancelUrl,
  });

  return { providerSessionId: session.id, url: session.url };
};

/** Verify Stripe webhook signature and parse the event. */
const constructStripeEvent = (rawBody, signature) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new ApiError('Stripe webhook secret is not configured', 503);
  return getStripe().webhooks.constructEvent(rawBody, signature, secret);
};

/** Resolve payment intent id from a completed Checkout Session object. */
const resolveCheckoutPaymentReference = async (session) => {
  const fromEvent = paymentIntentId(session.payment_intent);
  if (fromEvent) return fromEvent;

  const full = await getStripe().checkout.sessions.retrieve(session.id);
  return paymentIntentId(full.payment_intent) || session.id;
};

/** Normalize order.paymentReference (pi_… or cs_…) to a PaymentIntent id for refunds. */
export const resolveStripePaymentIntentId = async (paymentReference) => {
  if (!paymentReference) throw new ApiError('No payment reference on order', 400);
  if (paymentReference.startsWith('pi_')) return paymentReference;

  if (!paymentReference.startsWith('cs_')) {
    throw new ApiError('Unsupported payment reference for Stripe refund', 400);
  }

  const session = await getStripe().checkout.sessions.retrieve(paymentReference);
  const id = paymentIntentId(session.payment_intent);
  if (!id) throw new ApiError('Checkout session has no payment intent', 400);
  return id;
};

/** Create a Stripe refund for a PaymentIntent (optional partial amount). */
export const createStripeRefund = async ({ paymentIntentId: piId, amount }) => {
  try {
    const params = { payment_intent: piId };
    if (amount != null) params.amount = amount;
    return await getStripe().refunds.create(params);
  } catch (err) {
    if (err.type === 'StripeInvalidRequestError') throw new ApiError(err.message, 400);
    throw new ApiError('Stripe refund failed', 502);
  }
};

/** Dispatch checkout.session.completed / charge.refunded Stripe events. */
const handleStripeWebhookEvent = async (event) => {
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const paymentSessionId = session.metadata?.paymentSessionId;
    if (!paymentSessionId) return;

    await assertPaymentSessionForFulfillment(paymentSessionId, { provider: 'stripe' });
    await fulfillPaymentSession(paymentSessionId, await resolveCheckoutPaymentReference(session));
    return;
  }

  if (event.type === 'charge.refunded') {
    const charge = event.data.object;
    if (charge.refunded) await syncOrderRefundedFromStripe(paymentIntentId(charge.payment_intent));
  }
};

// ── Paymob ──

/** Flatten Paymob error payloads (string or nested field maps) for ApiError. */
const paymobErrorMessage = (data) => {
  if (!data) return 'Paymob request failed';
  if (typeof data.detail === 'string') return data.detail;
  if (typeof data.message === 'string') return data.message;
  try {
    const serialized = JSON.stringify(data);
    return serialized.length > 400 ? 'Paymob request failed' : serialized;
  } catch {
    return 'Paymob request failed';
  }
};

/** POST JSON to Paymob Flash APIs with Secret Key auth. */
const paymobFetch = async (path, body) => {
  const secretKey = process.env.PAYMOB_SECRET_KEY;
  if (!secretKey) throw new ApiError('Paymob is not configured', 503);

  const res = await fetch(`${PAYMOB_HOST}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Token ${secretKey}`,
    },
    body: JSON.stringify(body),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(paymobErrorMessage(data), 502);
  return data;
};

/** Processed + response callback URL Paymob should hit. */
const paymobWebhookUrl = (req) => {
  const explicit = process.env.PAYMOB_NOTIFICATION_URL?.trim();
  if (explicit) return explicit;

  const base = (process.env.API_PUBLIC_URL || process.env.PAYMOB_WEBHOOK_BASE_URL || '').replace(/\/$/, '');
  if (base) return `${base}/api/v1/webhooks/paymob`;

  const host = req?.get?.('x-forwarded-host') || req?.get?.('host');
  if (!host) return null;
  const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  return `${proto}://${host}/api/v1/webhooks/paymob`;
};

/** Build Paymob billing_data payload from the authenticated user. */
const paymobBillingData = (user) => {
  const [firstName, ...rest] = (user.name || 'Customer').trim().split(/\s+/);
  return {
    apartment: 'NA',
    // Paymob refuses a payment without an email; guests may not give one.
    email: user.email || 'guest@oxxilapharma.com',
    floor: 'NA',
    first_name: firstName,
    street: 'NA',
    building: 'NA',
    phone_number: user.phone || '01000000000',
    shipping_method: 'NA',
    postal_code: 'NA',
    city: 'Cairo',
    country: 'EGY',
    last_name: rest.join(' ') || '-',
    state: 'Cairo',
  };
};

/** Create a Paymob Intention and return Unified Checkout URL. */
const createPaymobCheckout = async ({ paymentSessionId, totalPrice, user, req }) => {
  const integrationId = Number(process.env.PAYMOB_INTEGRATION_ID);
  const publicKey = process.env.PAYMOB_PUBLIC_KEY;
  if (!integrationId || !publicKey) {
    throw new ApiError('Paymob integration settings are not configured', 503);
  }

  const amountCents = toMinorUnits(totalPrice);
  const currency = process.env.PAYMOB_CURRENCY || 'EGP';
  const callbackUrl = paymobWebhookUrl(req);

  const intention = await paymobFetch('/v1/intention/', {
    amount: amountCents,
    currency,
    payment_methods: [integrationId],
    items: [{ name: 'Oxxila order', amount: amountCents, quantity: 1 }],
    billing_data: paymobBillingData(user),
    special_reference: paymentSessionId,
    extras: { paymentSessionId },
    expiration: Math.floor(STOCK_HOLD_MS / 1000),
    ...(callbackUrl && {
      notification_url: callbackUrl,
      redirection_url: callbackUrl,
    }),
  });

  const clientSecret = intention.client_secret;
  if (!clientSecret) throw new ApiError('Paymob intention creation failed', 502);

  const checkoutUrl =
    `${PAYMOB_HOST}/unifiedcheckout/?publicKey=${encodeURIComponent(publicKey)}` +
    `&clientSecret=${encodeURIComponent(clientSecret)}`;

  return {
    providerSessionId: String(intention.intention_order_id ?? intention.id ?? clientSecret),
    url: checkoutUrl,
  };
};

// Paymob redirect query keys that arrive as "true"/"false" strings
const PAYMOB_REDIRECT_BOOL_KEYS = [
  'pending',
  'success',
  'is_auth',
  'is_capture',
  'is_standalone_payment',
  'is_voided',
  'is_refunded',
  'is_3d_secure',
  'has_parent_transaction',
  'error_occured',
];

/** Flatten Paymob GET redirect query into the same obj shape as the POST webhook. */
const parsePaymobRedirectQuery = (query) => {
  const obj = {
    id: query.id,
    amount_cents: query.amount_cents,
    integration_id: query.integration_id,
    created_at: query.created_at,
    currency: query.currency,
    owner: query.owner,
    order: query.order != null ? { id: query.order, merchant_order_id: query.merchant_order_id } : undefined,
    source_data: {
      type: query['source_data.type'],
      pan: query['source_data.pan'],
      sub_type: query['source_data.sub_type'],
    },
  };

  for (const key of PAYMOB_REDIRECT_BOOL_KEYS) obj[key] = parseBool(query[key]);
  return { hmac: query.hmac, obj };
};

/** Front-end return URL after Paymob redirect (success/fail). */
const buildPaymobReturnUrl = ({ success, merchantOrderId }) => {
  const base =
    process.env.PAYMOB_RETURN_URL ||
    process.env.STRIPE_SUCCESS_URL?.replace(/\?.*$/, '') ||
    'http://localhost:3000/checkout-test.html';

  const url = new URL(base);
  url.searchParams.set('payment', success ? 'completed' : 'failed');
  if (merchantOrderId) url.searchParams.set('paymentSessionId', merchantOrderId);
  return url.toString();
};

/** HMAC concat uses lowercase "true"/"false" for bools (Paymob POST body). */
const hmacField = (value) => {
  if (value == null) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
};

/** Verify Paymob HMAC signature over the canonical field concatenation. */
const verifyPaymobHmac = (obj, hmac) => {
  const secret = process.env.PAYMOB_HMAC_SECRET;
  if (!secret) throw new ApiError('Paymob HMAC secret is not configured', 503);
  const received = String(hmac || '').toLowerCase();
  if (!received) return false;

  const parts = [
    obj.amount_cents,
    obj.created_at,
    obj.currency,
    obj.error_occured,
    obj.has_parent_transaction,
    obj.id,
    obj.integration_id,
    obj.is_3d_secure,
    obj.is_auth,
    obj.is_capture,
    obj.is_refunded,
    obj.is_standalone_payment,
    obj.is_voided,
    obj.order?.id,
    obj.owner,
    obj.pending,
    obj.source_data?.pan,
    obj.source_data?.sub_type,
    obj.source_data?.type,
    obj.success,
  ].map(hmacField);

  const digest = crypto.createHmac('sha512', secret).update(parts.join('')).digest('hex');
  const expected = Buffer.from(digest, 'utf8');
  const actual = Buffer.from(received, 'utf8');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
};

/** Verify HMAC then fulfill (or mark failed) the linked PaymentSession. */
const processPaymobTransaction = async (obj, hmac) => {
  if (!verifyPaymobHmac(obj, hmac)) throw new ApiError('Invalid Paymob signature', 400);

  const paymentSessionId = obj.order?.merchant_order_id;
  if (!obj.success) {
    // Only pending → failed; never interrupt processing/completed, and keep failed recoverable
    if (paymentSessionId) {
      await PaymentSession.updateOne(
        { _id: paymentSessionId, status: 'pending' },
        { status: 'failed' }
      );
    }
    return;
  }

  if (!paymentSessionId) throw new ApiError('Paymob callback missing merchant_order_id', 400);

  await assertPaymentSessionForFulfillment(paymentSessionId, {
    provider: 'paymob',
    amountCents: Number(obj.amount_cents),
  });
  await fulfillPaymentSession(paymentSessionId, String(obj.id));
};

/** Refund a Paymob transaction by id (amount in cents). */
export const createPaymobRefund = async ({ transactionId, amountCents }) => {
  const data = await paymobFetch('/api/acceptance/void_refund/refund', {
    transaction_id: Number(transactionId),
    amount_cents: amountCents,
  });

  if (!data?.id && !data?.success) {
    throw new ApiError(data?.detail || data?.message || 'Paymob refund failed', 502);
  }
  return data;
};

// ── Providers ──

/** Persist providerSessionId on the PaymentSession and return launch payload. */
const persistProviderLaunch = async (paymentSession, { providerSessionId, ...payload }) => {
  paymentSession.providerSessionId = providerSessionId;
  await paymentSession.save();
  return payload;
};

/** Provider launch strategies keyed by PaymentSession.provider. */
const paymentProviders = {
  stripe: async ({ paymentSession, totalPrice, user }) =>
    persistProviderLaunch(
      paymentSession,
      await createStripeCheckoutSession({
        paymentSessionId: paymentSession._id.toString(),
        totalPrice,
        userEmail: user.email,
      })
    ),

  paymob: async ({ paymentSession, totalPrice, user, req }) =>
    persistProviderLaunch(
      paymentSession,
      await createPaymobCheckout({
        paymentSessionId: paymentSession._id.toString(),
        totalPrice,
        user: { name: user.name, email: user.email, phone: user.phone },
        req,
      })
    ),
};

// ── Route handlers ──

/**
 * @desc    Start card checkout — order is created on provider webhook success
 * @route   POST /api/v1/orders/payment-session
 * @access  Private
 */
export const createPaymentSession = asyncHandler(async (req, res, next) => {
  const { addressId, governorateId, districtId, addressLine, phone, provider, saveAddress, label, setAsDefault, locale } =
    req.body;
  const userId = req.user._id;

  const enabled = await PaymentGateway.isGatewayEnabled(provider);
  if (!enabled) {
    return next(new ApiError(`Payment provider "${provider}" is currently disabled`, 400));
  }

  // A retry (back from the payment page, pay again) must not compete with its own older hold.
  await releaseUserHolds(userId);

  const addressInput = { addressId, governorateId, districtId, addressLine, phone };
  const resolved = await resolveCheckoutAddressInput(userId, addressInput);
  const checkout = await prepareCheckoutFromCart(userId, resolved);

  if (saveAddress && !addressId) {
    await appendUserAddress(userId, resolved, { label, isDefault: setAsDefault ?? false });
  }

  const { paymentSession, providerPayload } = await startCardPayment({
    provider,
    checkout,
    sessionDoc: { ...buildPaymentSessionDoc(userId, provider, checkout, locale, await attributionOf({ ...checkout, userId, ref: req.body.ref })), adClient: adClientOf(req) },
    payer: req.user,
    req,
  });
  respondWithPaymentSession(res, { paymentSession, providerPayload });
});

/**
 * @desc    Start a card checkout without an account
 * @route   POST /api/v1/orders/guest/payment-session
 * @access  Public
 */
export const createGuestPaymentSession = asyncHandler(async (req, res, next) => {
  const { provider, locale, ref } = req.body;
  if (!(await PaymentGateway.isGatewayEnabled(provider))) {
    return next(new ApiError(`Payment provider "${provider}" is currently disabled`, 400));
  }
  await releaseGuestHolds(normalizePhone(req.body.phone));
  const checkout = await prepareGuestOrder(req.body);
  const { paymentSession, providerPayload } = await startCardPayment({
    provider,
    checkout,
    sessionDoc: { ...buildPaymentSessionDoc(null, provider, checkout, locale, await attributionOf({ ...checkout, ref })), adClient: adClientOf(req) },
    payer: { name: checkout.customerName, email: checkout.guest.email, phone: checkout.shippingAddress.phone },
    req,
  });
  respondWithPaymentSession(res, { paymentSession, providerPayload, key: guestKey('payment', paymentSession._id) });
});

/** Save the session, set its stock aside and open the provider's page (undone if any step fails). */
const startCardPayment = async ({ provider, checkout, sessionDoc, payer, req }) => {
  const startProvider = paymentProviders[provider];
  if (!startProvider) throw new ApiError('Invalid payment provider', 400);

  const paymentSession = await PaymentSession.create(sessionDoc);

  // Set the stock aside while the shopper is on the payment page (all lines or none).
  try {
    await takeStock(checkout.orderItems);
  } catch (err) {
    await PaymentSession.deleteOne({ _id: paymentSession._id });
    throw err;
  }
  paymentSession.stockReserved = true;
  paymentSession.reservedUntil = new Date(Date.now() + STOCK_HOLD_MS);
  await PaymentSession.updateOne(
    { _id: paymentSession._id },
    { stockReserved: true, reservedUntil: paymentSession.reservedUntil }
  );

  let providerPayload;
  try {
    providerPayload = await startProvider({
      paymentSession,
      totalPrice: checkout.totalPrice,
      user: payer,
      req,
    });
  } catch (err) {
    await releaseHold({ _id: paymentSession._id });
    await PaymentSession.deleteOne({ _id: paymentSession._id });
    throw err;
  }
  return { paymentSession, providerPayload };
};

const respondWithPaymentSession = (res, { paymentSession, providerPayload, key }) =>
  sendResponse(res, {
    statusCode: 201,
    message: 'Payment session created successfully',
    data: {
      paymentSessionId: paymentSession._id,
      ...(key ? { key } : {}),
      provider: paymentSession.provider,
      totalPrice: paymentSession.totalPrice,
      expiresAt: paymentSession.expiresAt,
      reservedUntil: paymentSession.reservedUntil,
      ...providerPayload,
    },
  });

/**
 * @desc    Stripe webhook
 * @route   POST /api/v1/webhooks/stripe
 * @access  Public
 */
export const stripeWebhook = asyncHandler(async (req, res) => {
  await handleStripeWebhookEvent(constructStripeEvent(req.body, req.headers['stripe-signature']));
  res.status(200).json({ received: true });
});

/**
 * @desc    Paymob processed callback (POST)
 * @route   POST /api/v1/webhooks/paymob
 * @access  Public
 */
export const paymobWebhook = asyncHandler(async (req, res) => {
  const { type, obj } = req.body ?? {};
  // Paymob sends hmac as a query param on processed callbacks, not always in the JSON body
  const hmac = req.body?.hmac || req.query?.hmac;
  if (type === 'TRANSACTION' && obj) await processPaymobTransaction(obj, hmac);
  res.status(200).json({ received: true });
});

/**
 * @desc    Paymob response callback (GET redirect)
 * @route   GET /api/v1/webhooks/paymob
 * @access  Public
 */
export const paymobRedirect = asyncHandler(async (req, res) => {
  const { obj, hmac } = parsePaymobRedirectQuery(req.query);
  const merchantOrderId = obj?.order?.merchant_order_id ?? req.query.merchant_order_id;
  // Prefer Paymob's success flag so the shopper lands on the frontend even if fulfillment errors
  let success = Boolean(obj?.success);

  try {
    if (!obj?.id) throw new ApiError('Invalid Paymob callback', 400);
    await processPaymobTransaction(obj, hmac);
    success = Boolean(obj.success);
  } catch (err) {
    console.error('[paymobRedirect]', err?.message || err);
    // Keep redirecting — POST webhook may still complete the order; frontend polls session status
  }

  res.redirect(302, buildPaymobReturnUrl({ success, merchantOrderId }));
});

/**
 * @desc    List enabled payment gateways for checkout
 * @route   GET /api/v1/payments/gateways/enabled
 * @access  Public
 */
export const getEnabledPaymentGateways = asyncHandler(async (req, res) => {
  await PaymentGateway.ensureDefaults();
  const gateways = await PaymentGateway.find({ isEnabled: true })
    .select('code name')
    .sort({ code: 1 })
    .lean();

  sendResponse(res, {
    message: 'Enabled payment gateways retrieved successfully',
    data: gateways,
  });
});

/**
 * @desc    Poll payment session status
 * @route   GET /api/v1/orders/payment-session/:id
 * @access  Private
 */
export const getPaymentSessionStatus = asyncHandler(async (req, res, next) => {
  const paymentSession = await PaymentSession.findOne({
    _id: req.params.id,
    user: req.user._id,
  }).populate('order');

  if (!paymentSession) return next(sessionNotFound(req.params.id));
  respondWithSessionStatus(res, paymentSession);
});

/**
 * @desc    Poll a guest's payment session
 * @route   GET /api/v1/orders/guest/payment-session/:id?key=
 * @access  Public (key)
 */
export const getGuestPaymentSessionStatus = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const paymentSession = isGuestKey('payment', id, req.query.key)
    ? await PaymentSession.findOne({ _id: id, user: null }).populate('order')
    : null;
  if (!paymentSession) return next(sessionNotFound(id));
  respondWithSessionStatus(res, paymentSession, {
    orderKey: paymentSession.order ? guestKey('order', paymentSession.order._id) : null,
  });
});

const respondWithSessionStatus = (res, paymentSession, extra = {}) =>
  sendResponse(res, {
    message: 'Payment session retrieved successfully',
    data: {
      _id: paymentSession._id,
      status: paymentSession.status,
      refundReason: paymentSession.refundReason ?? null,
      provider: paymentSession.provider,
      totalPrice: paymentSession.totalPrice,
      order: paymentSession.order,
      ...extra,
    },
  });

/** Validate Bosta webhook auth header against BOSTA_WEBHOOK_SECRET when set. */
const verifyBostaWebhook = (req) => {
  const secret = process.env.BOSTA_WEBHOOK_SECRET?.trim();
  if (!secret) return;

  const customHeader = process.env.BOSTA_WEBHOOK_AUTH_HEADER?.trim()?.toLowerCase();
  const header =
    (customHeader && req.headers[customHeader]) ||
    req.headers['x-bosta-signature'] ||
    req.headers['x-webhook-secret'] ||
    req.headers.authorization;

  const valid =
    header === secret ||
    header === `Bearer ${secret}` ||
    header === `Basic ${secret}` ||
    header === `Basic ${Buffer.from(secret).toString('base64')}`;

  if (!valid) throw new ApiError('Invalid Bosta webhook signature', 401);
};

/**
 * @desc    Bosta delivery state webhook
 * @route   POST /api/v1/webhooks/bosta
 * @access  Public
 */
export const bostaWebhook = asyncHandler(async (req, res) => {
  verifyBostaWebhook(req);

  const result = await handleBostaWebhookPayload(req.body);
  sendResponse(res, {
    message: result.handled
      ? 'Bosta webhook processed successfully'
      : 'Bosta webhook received (no matching record)',
    data: result,
  });
});
