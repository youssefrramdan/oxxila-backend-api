// src/scripts/backfillUserPhones.js
//
// One-off: collect every phone a customer has used (account phone, saved addresses and the
// delivery phone of each order) into User.phones, normalised and de-duplicated, and fill an
// empty account phone with the first of them. Safe to run again: it only adds numbers.
//
//   npm run phones:backfill -- --dry-run     # report only, write nothing
//   npm run phones:backfill
import mongoose from 'mongoose';
import databaseConnection from '../config/db.js';
import Order from '../models/Order.js';
import User from '../models/User.js';
import { uniquePhones } from '../utils/phoneNumber.js';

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
    let added = 0;

    for (const user of users) {
      const existing = uniquePhones(user.phones ?? []);
      const phones = uniquePhones([
        ...existing,
        user.phone,
        ...(user.addresses ?? []).map((address) => address.phone),
        ...(phonesByUser.get(String(user._id)) ?? []),
      ]);
      const needsAccountPhone = !String(user.phone ?? '').trim() && phones.length > 0;
      const sameList =
        phones.length === (user.phones ?? []).length && phones.every((p, i) => p === user.phones[i]);
      if (sameList && !needsAccountPhone) continue;

      changed += 1;
      added += phones.length - existing.length;
      if (needsAccountPhone) filledAccountPhone += 1;
      console.log(
        `${dryRun ? '[dry-run] ' : ''}${user.name || user.email} — ${phones.join(', ')}${
          needsAccountPhone ? ` (account phone ← ${phones[0]})` : ''
        }`
      );
      if (dryRun) continue;

      await User.updateOne(
        { _id: user._id },
        { $set: { phones, ...(needsAccountPhone ? { phone: phones[0] } : {}) } }
      );
    }

    console.log(
      `\n${users.length} users checked · ${changed} ${dryRun ? 'would change' : 'updated'} · ` +
        `${added} phones added · ${filledAccountPhone} empty account phones filled`
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
