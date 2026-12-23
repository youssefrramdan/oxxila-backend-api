// src/utils/bundles.js: a bundle is a normal product sold as a set of other products. It holds no
// units of its own: selling one takes its parts from stock (utils/stock.js), and the `stock` and
// price kept on it are worked out here whenever a part changes.
import Product from '../models/Product.js';

const round = (value) => Math.round(value * 100) / 100;

/** How many sets the parts are enough for. A missing or hidden part means none. */
export const setsAvailable = (bundleItems, parts) =>
  Math.max(
    0,
    Math.min(
      ...bundleItems.map(({ product, quantity }) => {
        const part = parts.get(String(product));
        return part?.isActive ? Math.floor((part.stock ?? 0) / quantity) : 0;
      }),
    ),
  );

/** Price of the parts bought one by one, and the bundle's price when it is a percentage off that. */
export const bundlePrices = ({ bundleItems, bundlePercent }, parts) => {
  const value = round(bundleItems.reduce((sum, { product, quantity }) => sum + (parts.get(String(product))?.price ?? 0) * quantity, 0));
  return { bundleValue: value, ...(bundlePercent ? { price: round(value * (1 - bundlePercent / 100)) } : {}) };
};

const loadParts = async (bundles, session) => {
  const ids = bundles.flatMap((bundle) => bundle.bundleItems.map((item) => item.product));
  const rows = await Product.find({ _id: { $in: ids } }, null, { session }).select('price stock isActive').lean();
  return new Map(rows.map((row) => [String(row._id), row]));
};

/** Refresh every bundle that holds one of these products, and any of them that is a bundle itself. */
export const syncBundles = async (productIds, session) => {
  if (!productIds?.length) return;
  const bundles = await Product.find({
    'bundleItems.0': { $exists: true },
    $or: [{ 'bundleItems.product': { $in: productIds } }, { _id: { $in: productIds } }],
  }, null, { session })
    .select('bundleItems bundlePercent')
    .lean();
  if (!bundles.length) return;
  const parts = await loadParts(bundles, session);
  await Product.bulkWrite(
    bundles.map((bundle) => ({
      updateOne: {
        filter: { _id: bundle._id },
        update: { $set: { stock: setsAvailable(bundle.bundleItems, parts), ...bundlePrices(bundle, parts) } },
        timestamps: false,
      },
    })),
    { session, ordered: false },
  );
};

/** Write each bundle's parts on its order line, so a later cancel gives back exactly what was taken. */
export const attachBundles = async (orderItems) => {
  const bundles = await Product.find({ _id: { $in: orderItems.map((item) => item.product) }, 'bundleItems.0': { $exists: true } })
    .select('bundleItems')
    .populate('bundleItems.product', 'name nameEn nameAr')
    .lean();
  if (!bundles.length) return orderItems;
  const partsOf = new Map(
    bundles.map((bundle) => [
      String(bundle._id),
      bundle.bundleItems
        .filter((item) => item.product)
        .map(({ product, quantity }) => ({
          product: product._id,
          quantity,
          nameEn: product.nameEn || product.name || '',
          nameAr: product.nameAr || '',
        })),
    ]),
  );
  return orderItems.map((item) => {
    const bundle = partsOf.get(String(item.product));
    return bundle ? { ...item, bundle } : item;
  });
};

/** What a set of order lines moves, per product: units of stock, and the sold counter shoppers see. */
export const stockMoves = (lines) => {
  const moves = new Map();
  const add = (product, stock, sold) => {
    const key = String(product);
    const move = moves.get(key) ?? { product, stock: 0, sold: 0 };
    move.stock += stock;
    move.sold += sold;
    moves.set(key, move);
  };
  for (const line of lines) {
    if (!line.bundle?.length) add(line.product, line.quantity, line.quantity);
    else {
      add(line.product, 0, line.quantity);
      for (const part of line.bundle) add(part.product, part.quantity * line.quantity, 0);
    }
  }
  return [...moves.values()];
};
