// src/utils/mailboxAccount.js
import User from '../models/User.js';
import { mailboxKey } from './emailAddress.js';

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The account that already uses this mailbox, however it was written (Gmail ignores dots and what follows a +). */
export const accountOfMailbox = (email, exceptId = null) => {
  const key = mailboxKey(email);
  const [local, domain] = key.split('@');
  const same = domain === 'gmail.com' ? { $regex: `^${[...local].map(escape).join('\\.?')}(\\+[^@]*)?@(gmail|googlemail)\\.com$` } : key;
  return User.findOne({ email: same, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select('_id name').lean();
};
