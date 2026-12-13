// src/scripts/backfillUserPhones.js
//
// One-off: collect every phone a customer has used (account phone, saved addresses and the
// delivery phone of each order) into User.phones, normalised and de-duplicated, and fill an
// empty account phone with the first of them. An account phone typed in another format
// (+20…, 020…) is rewritten to its normalised form. Safe to run again: it only adds numbers.
//
//   npm run phones:backfill -- --dry-run     # report only, write nothing
//   npm run phones:backfill
import mongoose from 'mongoose';
import databaseConnection from '../config/db.js';
import Order from '../models/Order.js';
import User from '../models/User.js';
import { normalizePhone, uniquePhones } from '../utils/phoneNumber.js';

const dryRun = process.argv.includes('--dry-run');

async function main() {
  await databaseConnection();
  try {
    // Order phones per customer, oldest first so the first number used comes first.
    const orderPhones = await Order.aggregate([
      { $match: { user: { $ne: null }, 'shippingAddress.phone': { $nin: [null, ''] } } },
      { $sort: { createdAt: 1 } },
      { $group: { _id: '$user', phones: { $push: '$shippingAddress.phone' } } },
    ]);
    const phonesByUser = new Map(orderPhones.map((row) => [String(row._id), row.phones]));

    const users = await User.find({}).select('name email phone phones addresses.phone').lean();
    let changed = 0;
    let filledAccountPhone = 0;
    let fixedAccountPhone = 0;
    let added = 0;

    for (const user of users) {
      const existing = uniquePhones(user.phones ?? []);
      const phones = uniquePhones([
        ...existing,
        user.phone,
        ...(user.addresses ?? []).map((address) => address.phone),
        ...(phonesByUser.get(String(user._id)) ?? []),
      ]);
      const currentPhone = String(user.phone ?? '').trim();
      const needsAccountPhone = !currentPhone && phones.length > 0;
      const normalizedAccount = currentPhone ? normalizePhone(currentPhone) : '';
      const fixAccountPhone = Boolean(normalizedAccount) && normalizedAccount !== currentPhone;
      const accountPhone = needsAccountPhone ? phones[0] : fixAccountPhone ? normalizedAccount : null;
      const sameList =
        phones.length === (user.phones ?? []).length && phones.every((p, i) => p === user.phones[i]);
      if (sameList && !accountPhone) continue;

      changed += 1;
      added += phones.length - existing.length;
      if (needsAccountPhone) filledAccountPhone += 1;
      if (fixAccountPhone) fixedAccountPhone += 1;
      console.log(
        `${dryRun ? '[dry-run] ' : ''}${user.name || user.email} — ${phones.join(', ')}${
          accountPhone ? ` (account phone ${currentPhone || '∅'} → ${accountPhone})` : ''
        }`
      );
      if (dryRun) continue;

      await User.updateOne(
        { _id: user._id },
        { $set: { phones, ...(accountPhone ? { phone: accountPhone } : {}) } }
      );
    }

    console.log(
      `\n${users.length} users checked · ${changed} ${dryRun ? 'would change' : 'updated'} · ` +
        `${added} phones added · ${filledAccountPhone} empty account phones filled · ` +
        `${fixedAccountPhone} account phones reformatted`
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
