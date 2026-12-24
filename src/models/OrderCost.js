// src/models/OrderCost.js
import mongoose from 'mongoose';

/** What an order's goods cost the store on the day it was placed, so changing a product's cost never rewrites old profit. */
const orderCostSchema = new mongoose.Schema(
  {
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true, unique: true },
    lines: [
      new mongoose.Schema(
        {
          item: { type: mongoose.Schema.Types.ObjectId, required: true },
          product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
          quantity: { type: Number, required: true, min: 1 },
          /** null = the cost was not known then: reports show it as incomplete, never as free. */
          unitCost: { type: Number, default: null },
        },
        { _id: false }
      ),
    ],
  },
  { timestamps: true }
);

const OrderCost = mongoose.model('OrderCost', orderCostSchema);
export default OrderCost;
