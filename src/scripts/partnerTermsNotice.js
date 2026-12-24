// src/scripts/partnerTermsNotice.js
//
// Tell the current partners that the program terms changed (constants/partnerTerms.js): a line in their bell and an
// email. It is kept on each partner as a notice, never as an acceptance. Partners who accepted this version when they
// applied, or were already told, are skipped, so it is safe to run again.
//
//   node src/scripts/partnerTermsNotice.js                 # report only, writes and sends nothing
//   node src/scripts/partnerTermsNotice.js --send [--limit 20]
import mongoose from 'mongoose';
import databaseConnection from '../config/db.js';
import { TERMS_VERSION } from '../constants/partnerTerms.js';
import PartnerApplication from '../models/PartnerApplication.js';
import User from '../models/User.js';
import { isPlaceholderEmail } from '../services/partners/access.js';
import { notifyPartner } from '../services/partners/notify.js';

const send = process.argv.includes('--send');
const at = process.argv.indexOf('--limit');
const limit = at > 0 ? Number(process.argv[at + 1]) : 0;

async function main() {
  await databaseConnection();
  try {
    const accepted = await PartnerApplication.distinct('user', { 'terms.version': TERMS_VERSION });
    const filter = { 'partner.isPartner': true, _id: { $nin: accepted }, 'partner.termsNotice.version': { $ne: TERMS_VERSION } };
    const partners = await User.find(filter).sort({ _id: 1 }).limit(limit).select('name email partner.locale').lean();
    const noEmail = partners.filter((p) => isPlaceholderEmail(p.email)).length;
    console.log(`Terms ${TERMS_VERSION}. To tell: ${partners.length} (without an email: ${noEmail}). Accepted when applying: ${accepted.length}.`);
    if (!send) return console.log('Report only: nothing written or sent. Add --send.');
    let told = 0;
    for (const p of partners) {
      const claimed = await User.updateOne({ _id: p._id, 'partner.termsNotice.version': { $ne: TERMS_VERSION } }, { $set: { 'partner.termsNotice': { version: TERMS_VERSION, sentAt: new Date() } } }, { timestamps: false });
      if (!claimed.modifiedCount) continue;
      const mailed = await notifyPartner('termsUpdated', { userId: p._id, to: isPlaceholderEmail(p.email) ? null : p.email, params: { version: TERMS_VERSION }, mail: { locale: p.partner?.locale ?? 'ar', name: p.name } });
      told += 1;
      if (!mailed) console.log(`  no email reached ${p._id}: only the bell`);
    }
    console.log(`Told: ${told}.`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
