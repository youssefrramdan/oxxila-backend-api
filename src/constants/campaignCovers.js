// src/constants/campaignCovers.js: which ready picture of the site (Oxxila/public/images/covers) suits a campaign or batch.
const KEYWORDS = [
  [/واقي|sunscreen/i, 'sunscreen'],
  [/بالليل|night/i, 'night'],
  [/دهنية|حبوب|acne|oily/i, 'acne'],
  [/سيروم|serum/i, 'serum'],
  [/غسول|cleanser/i, 'cleanser'],
  [/ترطيب|كريم|cream/i, 'cream'],
  [/قبل وبعد|14 يوم|دفعة|before/i, 'routine'],
];
const BY_KIND = { content: 'woman-serum', sales: 'serum', boost: 'cleanser', batch: 'routine' };
export const readyCover = ({ titleAr = '', titleEn = '', kind = 'batch' }) => `/images/covers/${KEYWORDS.find(([word]) => word.test(`${titleAr} ${titleEn}`))?.[1] ?? BY_KIND[kind]}.webp`;
