// src/data/knowledge/build.js — short ways to write the knowledge center's first content.

/** A line in both languages. */
export const l = (ar, en) => ({ ar, en });
/** An ingredient: its name and what it is there for. */
export const ing = (nameAr, nameEn, textAr, textEn) => ({ nameAr, nameEn, textAr, textEn });
/** A question. `words`: other words people search with. */
export const q = (key, section, [titleAr, bodyAr], [titleEn, bodyEn], words = '', featured = false) => ({
  key, kind: 'faq', section, titleAr, bodyAr, titleEn, bodyEn, keywords: split(words), featured,
});
/** A ready text. {الكود} and {code} become the partner's own code when it is copied. */
export const t = (key, format, [titleAr, bodyAr], [titleEn, bodyEn], words = '', featured = false) => ({
  key, kind: 'template', format, titleAr, bodyAr, titleEn, bodyEn, keywords: split(words), featured,
});
const split = (words) => words.split(',').map((w) => w.trim()).filter(Boolean);

/** Said under every guide: the pack always wins. */
export const packFirst = l('لو المكتوب على العلبة مختلف عن هنا، امشي على العلبة وبلّغنا.', 'If the pack says something different, follow the pack and tell us.');
export const patchTest = l('جرّبه الأول على حتة صغيرة من الجلد واستنى 24 ساعة.', 'Try it on a small patch of skin first and wait 24 hours.');
export const eyes = l('ابعده عن العين. لو دخل فيها، اشطفها بمية كتير.', 'Keep it away from the eyes. If it gets in, rinse with plenty of water.');
export const askDoctor = l('حامل أو بترضّعي أو بتتعالجي عند دكتور جلدية؟ اسألي الدكتور قبل ما تستخدميه.', 'Pregnant, breastfeeding or under a dermatologist\'s care? Ask your doctor before using it.');
