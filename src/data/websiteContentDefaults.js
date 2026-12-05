// src/data/websiteContentDefaults.js
/**
 * English + Arabic text for the website content the dashboard edits
 * (offers bar, "How it works", certificate button).
 *
 * The store shows only what is saved, so every text needs both languages.
 * Used for a fresh store's defaults and by `scripts/seed-website-content.js`,
 * which fills an empty Arabic (or English) field when the other language matches a text below.
 */

export const UTILITY_BAR_PROMOS_SEED = [
  {
    titleEn: 'Free shipping over 50 EGP orders',
    titleAr: 'شحن مجاني للطلبات فوق 50 جنيه',
    subtitleEn: 'Limited-time offer',
    subtitleAr: 'عرض لفترة محدودة',
  },
  {
    titleEn: 'Return within 20 days',
    titleAr: 'إرجاع خلال 20 يومًا',
    subtitleEn: 'from purchase date',
    subtitleAr: 'من تاريخ الشراء',
  },
  {
    titleEn: 'Dermatologist-trusted skincare',
    titleAr: 'عناية بالبشرة موثوقة من أطباء الجلدية',
    subtitleEn: 'Authentic products only',
    subtitleAr: 'منتجات أصلية فقط',
  },
  {
    titleEn: 'Fast delivery across Egypt',
    titleAr: 'توصيل سريع في أنحاء مصر',
    subtitleEn: '2–5 business days',
    subtitleAr: 'خلال 2–5 أيام عمل',
  },
];

export const HOW_IT_WORKS_SEED = {
  titleEn: 'How it works',
  titleAr: 'كيف يعمل',
  steps: [
    {
      titleEn: 'Choose Your Skin Concern',
      titleAr: 'اختر مشكلة بشرتك',
      descriptionEn:
        'Select your main concern — acne, pigmentation, sensitivity, dryness, or pores — and we will instantly filter the right products for you.',
      descriptionAr:
        'حدد مشكلتك الرئيسية — حب الشباب أو التصبغات أو الحساسية أو الجفاف أو المسام — وسنرشح لك المنتجات المناسبة فورًا.',
    },
    {
      titleEn: 'Get Clear, Doctor-Based Explanations',
      titleAr: 'احصل على شرح واضح مبني على رأي الأطباء',
      descriptionEn:
        'Understand ingredients and routines with expert-backed guidance tailored to your unique skin profile and goals.',
      descriptionAr: 'افهم المكونات والروتينات بإرشاد خبراء مصمم لملفك الشخصي وأهداف بشرتك.',
    },
    {
      titleEn: 'One Step Checkout & Delivery',
      titleAr: 'إتمام الشراء والتوصيل بخطوة واحدة',
      descriptionEn:
        'Add to cart, checkout securely, and get dermatologist-trusted products delivered straight to your door.',
      descriptionAr: 'أضف إلى السلة، وأكمل الدفع بأمان، واستلم منتجات موثوقة من أطباء الجلدية حتى باب منزلك.',
    },
  ],
};

export const CERTIFICATE_SEED = {
  titleEn: 'View Certificate',
  titleAr: 'عرض الشهادة',
};

export const DELIVERY_SEED = {
  messageEn: 'We usually deliver within 2–5 business days.',
  messageAr: 'نوصّل عادةً خلال ٢ إلى ٥ أيام عمل.',
};

/**
 * Extra English ⇄ Arabic pairs for wording admins already saved
 * (older defaults and edited numbers), so the seed can fill their other language too.
 */
const EXTRA_PAIRS = [
  ['Free shipping over 1000 EGP orders', 'شحن مجاني للطلبات فوق 1000 جنيه'],
  ['Return within 14 days', 'إرجاع خلال 14 يومًا'],
  ['2–3 business days', 'خلال 2–3 أيام عمل'],
];

/** Lower-cased, spacing / dash / apostrophe differences and stray leading digits removed. */
export function normalizeSeedText(value) {
  return String(value ?? '')
    .trim()
    .replace(/^\d+(?=\p{L})/u, '')
    .replace(/[‐-―−-]/g, '-')
    .replace(/[’']/g, "'")
    .replace(/\bwe'll\b/gi, 'we will')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** Every known English ⇄ Arabic pair. */
export function knownTranslationPairs() {
  const pairs = [...EXTRA_PAIRS];
  for (const promo of UTILITY_BAR_PROMOS_SEED) {
    pairs.push([promo.titleEn, promo.titleAr], [promo.subtitleEn, promo.subtitleAr]);
  }
  pairs.push([HOW_IT_WORKS_SEED.titleEn, HOW_IT_WORKS_SEED.titleAr]);
  for (const step of HOW_IT_WORKS_SEED.steps) {
    pairs.push([step.titleEn, step.titleAr], [step.descriptionEn, step.descriptionAr]);
  }
  pairs.push([CERTIFICATE_SEED.titleEn, CERTIFICATE_SEED.titleAr]);
  pairs.push([DELIVERY_SEED.messageEn, DELIVERY_SEED.messageAr]);
  return pairs;
}
