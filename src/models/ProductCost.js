// src/models/ProductCost.js
import mongoose from 'mongoose';

/**
 * What one unit costs the store. Kept apart from Product on purpose: products are read by dozens of public endpoints,
 * and this must never reach a shopper or a partner. Read it only through services/productCosts.js.
 */
const productCostSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true, unique: true },
    cost: { type: Number, required: true, min: 0 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

const ProductCost = mongoose.model('ProductCost', productCostSchema);
export default ProductCost;
