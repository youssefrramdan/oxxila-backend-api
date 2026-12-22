// src/services/partners/knowledge/seed.js
//
// What the seed should write: only what is not there yet. What the team changed, hid or deleted stays as it is,
// because those records keep their seedKey. Pure, so the tests can run it twice without a database.

/**
 * @param content { products: [{ slug, otherSlugs, guide, entries }], general: [entry], media: [picture of the brand], how: [guide] }
 * @param state { products: [Product], seedKeys: Set of every seedKey saved before, guided: Set of product ids with a guide,
 *   untopiced: Set of seedKeys of questions saved before questions had a topic }
 */
export const planSeed = ({ products, general, media = [], how = [] }, state) => {
  const bySlug = new Map(state.products.map((p) => [p.slug, p]));
  const plan = { guides: [], entries: [], media: [], how: [], topics: [], missingProducts: [], kept: 0 };
  const add = (list, doc) => {
    if (state.seedKeys.has(doc.seedKey)) plan.kept += 1;
    else list.push(doc);
  };
  let order = 0;
  const entryDoc = ({ key, ...entry }, product) => {
    order += 1;
    return { ...entry, product, visibility: 'partners', order, seedKey: `entry:${key}` };
  };
  products.forEach((source, i) => {
    const product = [source.slug, ...(source.otherSlugs ?? [])].map((slug) => bySlug.get(slug)).find(Boolean);
    if (!product) {
      plan.missingProducts.push(source.slug);
      return;
    }
    if (state.guided.has(String(product._id))) plan.kept += 1;
    else add(plan.guides, { ...source.guide, product: product._id, visibility: 'partners', order: i + 1, seedKey: `guide:${source.slug}` });
    for (const entry of source.entries) add(plan.entries, entryDoc(entry, product._id));
    (product.images ?? []).forEach((url, n) =>
      add(plan.media, {
        product: product._id,
        titleAr: n ? `صورة العبوة ${n + 1}` : 'صورة العبوة',
        titleEn: n ? `Pack photo ${n + 1}` : 'Pack photo',
        url,
        keywords: ['عبوة', 'منتج', 'pack'],
        visibility: 'partners',
        order: i * 10 + n + 1,
        seedKey: `media:${source.slug}:${n}`,
      })
    );
  });
  for (const entry of general) {
    add(plan.entries, entryDoc(entry, null));
    // Saved before questions had a topic: only that new field is written.
    if (entry.topic && state.untopiced?.has(`entry:${entry.key}`)) plan.topics.push({ seedKey: `entry:${entry.key}`, topic: entry.topic });
  }
  how.forEach((guide, i) => add(plan.how, { ...guide, visibility: 'partners', order: i + 1, seedKey: `how:${guide.topic}` }));
  media.forEach(({ key, ...picture }, n) => add(plan.media, { ...picture, product: null, visibility: 'partners', order: products.length * 10 + n + 1, seedKey: `media:brand:${key}` }));
  return plan;
};
