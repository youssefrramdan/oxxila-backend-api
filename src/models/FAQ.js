// src/models/FAQ.js
import mongoose from 'mongoose';

const faqSchema = new mongoose.Schema(
  {
    question: {
      type: String,
      required: [true, 'Question is required'],
      trim: true,
      maxlength: [300, 'Question cannot exceed 300 characters'],
    },
    answer: {
      type: String,
      required: [true, 'Answer is required'],
      trim: true,
      maxlength: [1000, 'Answer cannot exceed 1000 characters'],
    },
    /** English copy, optional: /en shows it, and search data on /en exists only with it. */
    questionEn: { type: String, trim: true, maxlength: 300, default: '' },
    answerEn: { type: String, trim: true, maxlength: 1000, default: '' },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      required: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

faqSchema.index({ product: 1 });

const FAQ = mongoose.model('FAQ', faqSchema);
export default FAQ;
