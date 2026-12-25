// src/scripts/partnerGroups.js
//
// The two groups the partners page starts with. They are ordinary groups: the team can edit, rename or delete them, and
// running this again never changes one that is there. One that was deleted would come back.
//
//   node src/scripts/partnerGroups.js            # report only, writes nothing
//   node src/scripts/partnerGroups.js --write
import mongoose from 'mongoose';
import databaseConnection from '../config/db.js';
import { STARTER_GROUPS } from '../constants/partnerStarterGroups.js';
import PartnerGroup from '../models/PartnerGroup.js';
import { cleanRules, membersOf } from '../services/partners/groups.js';

const write = process.argv.includes('--write');

async function main() {
  await databaseConnection();
  try {
    const members = await membersOf(STARTER_GROUPS.map((g) => cleanRules(g.rules)));
    for (const [i, { key, name, rules }] of STARTER_GROUPS.entries()) {
      const there = await PartnerGroup.exists({ seedKey: key });
      let state = there ? 'already there' : 'to add';
      if (write && !there) {
        await PartnerGroup.updateOne({ seedKey: key }, { $setOnInsert: { name, rules: cleanRules(rules) } }, { upsert: true, runValidators: true });
        state = 'added';
      }
      console.log(`${name}: ${state}. Partners in it now: ${members[i].length}.`);
    }
    if (!write) console.log('Report only: nothing written. Add --write.');
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
