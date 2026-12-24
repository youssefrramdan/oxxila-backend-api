// src/services/productDetail.js: one product with everything its page shows. The API answers with it, and the served
// page carries it (services/seo), so the page does not depend on a second request.
import Product from '../models/Product.js';
import { productPopulate, productSelect } from '../utils/populate/productPopulate.js';
import { refreshProductOffers } from '../utils/productOffer.js';
import { videoViews } from './productVideos.js';

export const BUNDLE_PART_FIELDS = 'name nameEn nameAr slug images price stock isActive';
const DETAIL_FIELDS =
  'description advantages composition descriptionAr advantagesAr compositionAr catalog seo catalogId slugHistory bundleItems bundlePercent videos';

export const loadProductDetail = async (filter) => {
  const product = await Product.findOne(filter)
    .select(`${productSelect} ${DETAIL_FIELDS}`)
    .populate(productPopulate)
    .populate('bundleItems.product', BUNDLE_PART_FIELDS);
  if (!product) return null;
  await refreshProductOffers(product);
  return { ...product.toObject(), videos: await videoViews(product.videos) };
};
