// src/models/PrStock.js
//
// Units of a product held from the store stock for partners, by themselves (syncPrStock). Only `allocated` is stored;
// sent / reserved / left are worked out (utils/prOrders.js).
import mongoose from 'mongoose';

const prStockSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true, unique: true },
    allocated: { type: Number, min: 0, default: 0 },
    log: {
      type: [
        new mongoose.Schema(
          {
            qty: { type: Number, required: true },
            by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
            at: { type: Date, default: Date.now },
            note: { type: String, trim: true, maxlength: 200, default: '' },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
  },
  { timestamps: true }
);

const PrStock = mongoose.model('PrStock', prStockSchema);
export default PrStock;
