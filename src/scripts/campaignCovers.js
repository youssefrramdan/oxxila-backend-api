// src/scripts/campaignCovers.js: gives the campaigns and batches that have no cover one of the ready
// pictures of the site (Oxxila/public/images/covers). A cover somebody chose is never touched.
//   node src/scripts/campaignCovers.js           shows what would change
//   node src/scripts/campaignCovers.js --apply   writes it
import 'dotenv/config';
import mongoose from 'mongoose';
import { readyCover } from '../constants/campaignCovers.js';
import PartnerCampaign from '../models/PartnerCampaign.js';
import PrBatch from '../models/PrBatch.js';

const run = async () => {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false });
  for (const model of [PartnerCampaign, PrBatch]) {
    const empty = { coverImage: { $in: [null, ''] } };
    const rows = await model.find(empty).select('titleAr titleEn kind status').lean();
    console.log(`${model.modelName}: ${rows.length} without a cover of ${await model.countDocuments()}`);
    for (const row of rows) console.log(`  ${row.status} | ${row.titleAr} -> ${readyCover(row)}`);
    if (!apply || !rows.length) continue;
    // The raw collection, so the dates of the last edit stay as they are.
    const result = await model.collection.bulkWrite(rows.map((row) => ({ updateOne: { filter: { _id: row._id, ...empty }, update: { $set: { coverImage: readyCover(row) } } } })));
    console.log(`  saved: ${result.modifiedCount}`);
  }
  if (!apply) console.log('Nothing was written. Add --apply to save.');
  await mongoose.disconnect();
};

await run();
