// src/scripts/removeAllReviews.js
//
// One-off: remove every product review (the early test/fake ones) and reset the products'
// ratingsAverage / ratingsQuantity to 0. Before deleting, every review and every product's
// rating is saved to backups/reviews-backup-<timestamp>.json so nothing is lost for good.
//
//   npm run reviews:remove -- --dry-run     # count and list only, write nothing
//   npm run reviews:remove
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import databaseConnection from '../config/db.js';

const dryRun = process.argv.includes('--dry-run');
const ratedProducts = { $or: [{ ratingsQuantity: { $gt: 0 } }, { ratingsAverage: { $nin: [null, 0] } }] };

async function main() {
  await databaseConnection();
  try {
    const db = mongoose.connection.db;
    const reviews = await db.collection('reviews').find().sort({ createdAt: 1 }).toArray();
    const products = await db
      .collection('products')
      .find(ratedProducts)
      .project({ name: 1, ratingsAverage: 1, ratingsQuantity: 1 })
      .toArray();

    console.log(`Database: ${db.databaseName}`);
    for (const review of reviews) {
      const date = review.createdAt ? new Date(review.createdAt).toISOString().slice(0, 10) : '—';
      const text = String(review.comment ?? review.review ?? review.title ?? '').slice(0, 50);
      console.log(`  ${date}  ${review.rating ?? '?'}★  ${text}`);
    }
    console.log(`\n${reviews.length} reviews · ${products.length} products with a rating`);

    if (dryRun) {
      console.log('[dry-run] nothing written');
      return;
    }
    if (reviews.length === 0 && products.length === 0) {
      console.log('Nothing to remove');
      return;
    }

    const dir = path.resolve('backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(dir, `reviews-backup-${stamp}.json`);
    fs.writeFileSync(
      file,
      JSON.stringify({ takenAt: new Date(), db: db.databaseName, reviews, productRatings: products }, null, 2)
    );
    console.log(`Backup saved: ${file}`);

    const deleted = await db.collection('reviews').deleteMany({ _id: { $in: reviews.map((r) => r._id) } });
    const reset = await db
      .collection('products')
      .updateMany(ratedProducts, { $set: { ratingsQuantity: 0, ratingsAverage: 0 } });
    console.log(`Deleted ${deleted.deletedCount} reviews · reset ratings on ${reset.modifiedCount} products`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
