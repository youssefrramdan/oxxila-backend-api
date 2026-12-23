// src/utils/stockHolds.js
import logger from '../config/logger.js';
import PaymentSession from '../models/PaymentSession.js';
import { giveBackStock } from './stock.js';

/** How long stock stays set aside for a shopper on the card payment page (Stripe's minimum session life). */
export const STOCK_HOLD_MS = 30 * 60 * 1000;
const SWEEP_EVERY_MS = 60 * 1000;

/**
 * Give back the stock of one hold, exactly once. The flip of `stockReserved` is atomic, so the
 * sweeper, a new checkout by the same shopper and a payment callback can never both use it.
 * Returns true when this call released it.
 */
export const releaseHold = async (filter) => {
  const session = await PaymentSession.findOneAndUpdate(
    { ...filter, stockReserved: true },
    { $set: { stockReserved: false } },
    { returnDocument: 'before' }
  );
  if (!session) return false;
  await giveBackStock(session.items);
  return true;
};

/** Take a hold for fulfilment: true if the stock is still set aside for this session. */
export const consumeHold = async (paymentSessionId) =>
  Boolean(
    await PaymentSession.findOneAndUpdate(
      { _id: paymentSessionId, stockReserved: true },
      { $set: { stockReserved: false } }
    )
  );

/** A shopper starting a new card checkout drops their older unpaid holds first. */
export const releaseUserHolds = (userId) => releaseHoldsOf({ user: userId });
/** The same for a guest, known by delivery phone. */
export const releaseGuestHolds = (phone) => releaseHoldsOf({ user: null, 'shippingAddress.phone': phone });

const releaseHoldsOf = async (owner) => {
  const stale = await PaymentSession.find({ ...owner, stockReserved: true, status: { $in: ['pending', 'failed'] } })
    .select('_id')
    .lean();
  for (const { _id } of stale) await releaseHold({ _id, status: { $in: ['pending', 'failed'] } });
};

/** Release every hold whose time is up (unpaid or failed sessions only). */
export const releaseExpiredHolds = async () => {
  const due = await PaymentSession.find({
    stockReserved: true,
    status: { $in: ['pending', 'failed', 'expired'] },
    reservedUntil: { $lte: new Date() },
  })
    .select('_id')
    .limit(200)
    .lean();
  let released = 0;
  for (const { _id } of due) {
    if (await releaseHold({ _id, status: { $in: ['pending', 'failed', 'expired'] } })) released += 1;
  }
  if (released) logger.info(`Released ${released} expired stock hold(s)`);
  return released;
};

let timer = null;
/** Start the once-a-minute sweeper (server boot). */
export const startStockHoldSweeper = () => {
  if (timer) return;
  const run = () => releaseExpiredHolds().catch((err) => logger.error(`Stock hold sweep failed: ${err.message}`));
  run();
  timer = setInterval(run, SWEEP_EVERY_MS);
  timer.unref?.();
};
