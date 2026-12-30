// src/services/productList.js: the first page of the store's products, as GET /products gives it, for the page itself.
import Product from '../models/Product.js';
import ApiFeatures from '../utils/apiFeatures.js';
import { refreshProductOffers } from '../utils/productOffer.js';
import { productPopulate, productSelect } from '../utils/populate/productPopulate.js';

/** What the listing asks for when nothing is chosen (useCategoryProducts in the storefront). */
const FIRST_PAGE = { page: '1', limit: '12', sort: '-createdAt' };
// Long texts the cards do not show.
const NOT_ON_CARDS = ['description', 'descriptionAr', 'advantages', 'advantagesAr', 'composition', 'compositionAr'];

export const loadFirstProducts = async () => {
  const features = new ApiFeatures(
    Product.find({ isActive: true }).select(productSelect).populate(productPopulate),
    FIRST_PAGE
  ).sort();
  await features.paginate();
  const products = await features.mongooseQuery.lean();
  await refreshProductOffers(products);
  for (const product of products) for (const field of NOT_ON_CARDS) delete product[field];
  return {
    query: `?${new URLSearchParams(FIRST_PAGE)}`,
    data: products,
    pagination: { ...features.getPaginationResult(), results: products.length },
  };
};
