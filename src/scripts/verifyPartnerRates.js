// src/scripts/verifyPartnerRates.js
//
// Read-only. Before switching tiers on: does any partner's commission rate change?
// Compares the old flat rule with the new one (tiers on) for every partner. Exit code 1 if any differ.
//
//   npm run partners:verify-rates
import mongoose from 'mongoose';
import databaseConnection from '../config/db.js';
import LoyaltySettings from '../models/LoyaltySettings.js';
import User from '../models/User.js';
import { baseRateFor } from '../services/partners/program.js';

async function main() {
  await databaseConnection();
  try {
    const settings = (await LoyaltySettings.findOne({ singletonKey: 'main' })) ?? new LoyaltySettings();
    const tiersOn = {
      partnerCommissionRate: settings.partnerCommissionRate,
      partnerTiers: settings.partnerTiers,
      partnersHub: { tiersEnabled: true },
    };
    const partners = await User.find({ 'partner.isPartner': true }).select('name partner').lean();
    let changed = 0;
    for (const p of partners) {
      const before = p.partner.commissionRate ?? settings.partnerCommissionRate ?? 20;
      const after = baseRateFor(p, tiersOn);
      if (before !== after) {
        changed += 1;
        console.log(`  ${p._id} ${p.name}: ${before}% -> ${after}%`);
      }
    }
    console.log(`Partners checked: ${partners.length}. Rate would change for: ${changed}.`);
    if (changed) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
