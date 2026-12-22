// src/services/partners/knowledge/search.js
//
// Search of the knowledge center: finds an answer from a piece of a question, without AI. Pure, no database.
// Small words are dropped, words people swap are the same word, spelling slips are allowed, and rare words
// count more than common ones, so not every word of the question has to be there.
import { editDistance, words } from '../../../utils/searchIndex.js';

/** Words that say nothing about what is being asked (Egyptian Arabic and English). */
const STOP = new Set(
  words(
    `هل ينفع نفع ممكن ايه اي هو هي في فيه فيها من عن على علي مع و او ولا لا مش ما ده دي دا انا انت احنا هم اللي الذي التي
     عايز عاوز عايزه محتاج اقدر يقدر نقدر لو اذا لما كل كام ازاي كيف ليه لماذا امتي متي فين اين بعد قبل يا طب يعني بس كمان برضه جدا
     بتاع بتاعه بتاعت حاجه حد سؤال عندي عندك عنده ليا ليك له لها انه ان كان يكون بيكون الي ب ل
     بتمشي بيمشي يمشي تمشي بتشتغل بيشتغل يشتغل تشتغل نظام شرح لسه
     ياخد بياخد باخد اعمل يعمل بيعمل استخدم يستخدم استخدمه بستخدم احط بحط حط
     can i use the a an is it this that of for to in on with and or how what when where why do does my your me be are if not you there works work working does system`
  )
);

/** Groups of words (or phrases) that mean the same thing here. */
const SAME = [
  ['sunscreen', 'sunblock', 'sun block', 'sun screen', 'spf', 'صن بلوك', 'صن اسكرين', 'صن سكرين', 'صنبلوك', 'واقي شمس', 'واقي', 'كريم شمس'],
  ['cleanser', 'face wash', 'facewash', 'غسول', 'كلينزر', 'غسول وش', 'غسيل وش'],
  ['serum', 'سيروم', 'سيرم', 'سيرام'],
  ['moisturizer', 'moisturiser', 'hydrating', 'hydration', 'مرطب', 'ترطيب', 'مويسترايزر', 'بيرطب', 'يرطب'],
  ['niacinamide', 'نياسيناميد', 'نياسينامايد', 'نياسين', 'فيتامين ب3', 'vitamin b3'],
  ['retinal', 'retinol', 'retinoid', 'ريتينال', 'ريتينول', 'رتينول'],
  ['salicylic', 'bha', 'ساليسيليك', 'سالسيليك'],
  ['mandelic', 'aha', 'ماندليك', 'مانديليك'],
  ['vitamin c', 'فيتامين سي', 'فيتامين c'],
  ['acne', 'pimple', 'pimples', 'breakout', 'حب شباب', 'حبوب', 'حبايه', 'بثور'],
  ['pores', 'pore', 'مسام', 'مسامات'],
  ['oily', 'oil', 'sebum', 'دهني', 'دهنيه', 'دهون', 'زيوت', 'زيتي', 'زيتيه'],
  ['dry', 'dryness', 'جاف', 'جافه', 'جفاف', 'ناشف', 'ناشفه'],
  ['sensitive', 'sensitivity', 'allergy', 'irritation', 'حساس', 'حساسه', 'حساسيه', 'تهيج', 'احمرار', 'لسعه', 'بيلسع'],
  ['dark spots', 'pigmentation', 'brightening', 'تصبغات', 'تصبغ', 'تفتيح', 'بقع', 'اثار حبوب', 'كلف', 'نضاره'],
  ['pregnant', 'pregnancy', 'حامل', 'حمل', 'للحامل'],
  ['breastfeeding', 'nursing', 'رضاعه', 'مرضعه', 'مرضع', 'بترضع'],
  ['return', 'returns', 'refund', 'exchange', 'استرجاع', 'ارجاع', 'مرتجع', 'مرتجعات', 'ارجع', 'يرجع', 'بيرجع', 'ترجع', 'بترجع', 'ترجيع', 'استرداد', 'استبدال'],
  ['shipping', 'delivery', 'شحن', 'توصيل', 'يوصل', 'بيوصل', 'توصل', 'التوصيل'],
  ['commission', 'عموله', 'عمولتي', 'نسبتي', 'نسبه'],
  ['withdraw', 'withdrawal', 'payout', 'cash out', 'سحب', 'اسحب', 'فلوس', 'فلوسي', 'تحويل'],
  ['code', 'coupon', 'كود', 'كودي', 'كوبون'],
  ['discount', 'offer', 'خصم', 'عرض', 'عروض'],
  ['price', 'cost', 'سعر', 'بكام', 'تمن', 'ثمن', 'اسعار'],
  ['original', 'authentic', 'fake', 'اصلي', 'مضروب', 'تقليد', 'اصاله'],
  ['ingredient', 'ingredients', 'مكونات', 'مكون', 'تركيبه', 'تركيب'],
  ['routine', 'order', 'روتين', 'ترتيب'],
  ['morning', 'am', 'صباح', 'صبح', 'صباحا', 'النهار'],
  ['night', 'evening', 'pm', 'ليل', 'مساء', 'بليل', 'مساءا'],
  ['children', 'kids', 'teen', 'اطفال', 'طفل', 'مراهق', 'مراهقين', 'سن'],
  ['day', 'days', 'يوم', 'ايام'],
  ['photo', 'photos', 'picture', 'pictures', 'image', 'صوره', 'صور'],
  ['video', 'reel', 'reels', 'فيديو', 'ريل', 'ريلز'],
  ['post', 'caption', 'بوست', 'كابشن', 'منشور'],
  ['film', 'shoot', 'filming', 'تصوير', 'اصور', 'بصور'],
];

const ARABIC = /[\u0600-\u06FF]/;
/** Takes «ال، وال، بال، لل…» off the front of an Arabic word that stays long enough without it. */
export const stem = (word) => {
  if (!ARABIC.test(word)) return word;
  const cut = word.replace(/^(?:وال|بال|فال|كال|ولل|ال|لل)/, '');
  return cut.length >= 3 ? cut : word;
};

const stems = (text) => words(text).map(stem);
// Longest phrases first: «كريم شمس» before «شمس».
const PHRASES = SAME.flatMap((group, i) => group.map((phrase) => [stems(phrase), `=${i}`])).sort((a, b) => b[0].length - a[0].length);
const STARTS = new Map();
for (const entry of PHRASES) STARTS.set(entry[0][0], [...(STARTS.get(entry[0][0]) ?? []), entry]);

/** Text → its words, with every group above written as one token. */
export const toTokens = (text) => {
  const list = stems(text);
  const out = [];
  for (let i = 0; i < list.length; ) {
    const hit = (STARTS.get(list[i]) ?? []).find(([phrase]) => phrase.every((w, k) => list[i + k] === w));
    out.push(hit ? hit[1] : list[i]);
    i += hit ? hit[0].length : 1;
  }
  return out;
};

const vocabulary = [...new Set(PHRASES.filter(([p]) => p.length === 1).map(([p]) => p[0]))].filter((w) => w.length >= 4);
const slips = (word) => (word.length >= 8 ? 2 : word.length >= 4 ? 1 : 0);

/** The question's words, without the small ones. A misspelt «سيرووم» still becomes its group. */
export const queryTokens = (query) => {
  const known = toTokens(query).filter((w) => !STOP.has(w));
  const tokens = known.map((w) => {
    if (w.startsWith('=') || !slips(w)) return w;
    const near = vocabulary.find((v) => editDistance(w, v, 1) <= 1);
    return near ? (STARTS.get(near).find(([p]) => p.length === 1)?.[1] ?? w) : w;
  });
  return [...new Set(tokens)];
};

/** How well one word of the question is found in a field: 1 the same word, 0 nothing. */
const match = (token, set) => {
  if (set.has(token)) return 1;
  if (token.startsWith('=')) return 0;
  let best = 0;
  const max = slips(token);
  for (const word of set) {
    if (word.startsWith('=')) continue;
    if (token.length >= 3 && word.startsWith(token)) best = Math.max(best, 0.8);
    else if (word.length >= 4 && token.startsWith(word)) best = Math.max(best, 0.7);
    else if (max && editDistance(token, word, max) <= max) best = Math.max(best, 0.6);
  }
  return best;
};

/**
 * A document ready to be searched. `fields`: [[text, weight], ...]; the best field counts for each word.
 */
export const toDoc = (item, type, fields) => ({
  item,
  type,
  fields: fields.map(([text, weight]) => [new Set(toTokens([].concat(text).filter(Boolean).join(' '))), weight]),
});

/** Less than this share of the question found → not an answer to it. */
const MIN_SHARE = 0.5;

/** Documents that answer the question, the closest first: [{ item, type, score }]. */
export const rankDocs = (docs, query) => {
  const tokens = queryTokens(query);
  if (!tokens.length || !docs.length) return [];
  const hits = tokens.map((token) => docs.map((doc) => doc.fields.reduce((best, [set, weight]) => Math.max(best, weight * match(token, set)), 0)));
  // A word that is in few documents says more about the question than one that is everywhere.
  const weights = hits.map((row) => {
    const found = row.filter((h) => h > 0).length;
    return found ? Math.log(1 + docs.length / (found + 3)) : Math.log(1 + docs.length / 3) / 2;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  return docs
    .map((doc, d) => {
      let score = 0;
      let share = 0;
      hits.forEach((row, t) => {
        score += weights[t] * row[d];
        if (row[d] > 0) share += weights[t];
      });
      return { item: doc.item, type: doc.type, score: score / total, share: share / total };
    })
    .filter((r) => r.share >= MIN_SHARE && r.score > 0.15)
    .sort((a, b) => b.score - a.score);
};
