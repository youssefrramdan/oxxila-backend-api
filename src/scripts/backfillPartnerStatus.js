// src/scripts/backfillPartnerStatus.js
//
// One-off for the Partners Hub: mark every existing partner as an active legacy partner on the
// basic tier, and removed partners as suspended. Rates, codes and balances are not touched.
// Safe to run again: it only fills fields that are still empty.
//
//   npm run partners:backfill -- --dry-run     # report only, write nothing
//   npm run partners:backfill
import mongoose from 'mongoose';
import databaseConnection from '../config/db.js';
import User from '../models/User.js';

const dryRun = process.argv.includes('--dry-run');
const unset = { 'partner.status': null }; // matches missing too

async function main() {
  await databaseConnection();
  try {
    const active = { 'partner.isPartner': true, ...unset };
    const removed = { 'partner.isPartner': { $ne: true }, 'partner.since': { $ne: null }, ...unset };
    const [activeCount, removedCount, custom] = await Promise.all([
      User.countDocuments(active),
      User.countDocuments(removed),
      User.find({
        'partner.isPartner': true,
        $or: [{ 'partner.commissionRate': { $ne: null } }, { 'partner.discountValue': { $ne: null } }],
      })
        .select('name partner.commissionRate partner.discountValue')
        .lean(),
    ]);

    console.log(`Active partners to mark: ${activeCount}`);
    console.log(`Removed partners to mark suspended: ${removedCount}`);
    console.log(`Partners with their own rate or discount (kept as they are): ${custom.length}`);
    for (const p of custom) {
      console.log(`  ${p._id} ${p.name}: rate=${p.partner.commissionRate ?? '-'} discount=${p.partner.discountValue ?? '-'}`);
    }
    if (dryRun) return console.log('Dry run: nothing written.');

    const legacy = { 'partner.source': 'legacy', 'partner.type': 'individual', 'partner.tier': 'basic' };
    const a = await User.updateMany(active, { $set: { 'partner.status': 'active', ...legacy } }, { timestamps: false });
    const r = await User.updateMany(removed, { $set: { 'partner.status': 'suspended', ...legacy } }, { timestamps: false });
    console.log(`Written: ${a.modifiedCount} active, ${r.modifiedCount} suspended.`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
