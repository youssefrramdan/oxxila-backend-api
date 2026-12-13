// src/utils/userPhones.js
import User from '../models/User.js';
import logger from '../config/logger.js';
import { uniquePhones } from './phoneNumber.js';

/**
 * Add phones to a customer's `phones` list (normalised, no duplicates) and fill the account
 * phone when it is still empty. Never throws: a failure here must not break checkout.
 */
export async function recordUserPhones(userId, values) {
  if (!userId) return;
  const phones = uniquePhones(Array.isArray(values) ? values : [values]);
  if (phones.length === 0) return;

  try {
    await User.updateOne({ _id: userId }, { $addToSet: { phones: { $each: phones } } });
    await User.updateOne(
      { _id: userId, $or: [{ phone: '' }, { phone: null }, { phone: { $exists: false } }] },
      { $set: { phone: phones[0] } }
    );
  } catch (err) {
    logger.error(`Saving phones for user ${userId} failed: ${err.message}`);
  }
}
