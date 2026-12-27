// src/services/partners/banners.js — the public banners of the partners programme, edited in Website Content.
// An empty text means "use the store's built-in text"; the storefront holds those in both languages.
// Discounts and commissions are never typed: `{discount}` and `{rate}` are filled from the programme settings.
import ApiError from '../../utils/apiError.js';

export const BANNER_TEXTS = {
  home: { title1: 80, title2: 80, text: 300, code: 40, apply: 40, how: 40, perkCommission: 40, perkProducts: 40, perkChallenges: 40 },
  page: { title1: 80, title2: 80, lead: 300, code: 40 },
};
export const DEFAULT_AVERAGE_ORDER = 450;
const AVERAGE_ORDER = { min: 1, max: 100000 };
const LANGS = ['Ar', 'En'];

const TOKENS = ['discount', 'rate'];
/** "10%", "%10", "١٠٪": a number that would stay behind when the settings change. */
const TYPED_PERCENT = /[\d٠-٩]\s*[%٪]|[%٪]\s*[\d٠-٩]/;

export const bannerFields = (section) => Object.keys(BANNER_TEXTS[section]).flatMap((key) => LANGS.map((lang) => `${key}${lang}`));

/** What the store and the dashboard get: every field, whatever is missing in the saved document. */
export const bannersView = (saved) => {
  const section = (name) => ({
    showCode: saved?.[name]?.showCode !== false,
    image: saved?.[name]?.image ?? '',
    ...Object.fromEntries(bannerFields(name).map((field) => [field, saved?.[name]?.[field] ?? ''])),
  });
  return {
    home: { enabled: saved?.home?.enabled !== false, ...section('home') },
    page: { ...section('page'), averageOrder: saved?.page?.averageOrder ?? DEFAULT_AVERAGE_ORDER },
  };
};

const bad = (field, message, code) => new ApiError(message, 400, { code, details: { field } });

/** One text from the dashboard, or an error that says which field is wrong. */
const cleanText = (value, field, max) => {
  if (typeof value !== 'string') throw bad(field, `${field} must be text`, 'BAD_TEXT');
  const text = value.trim();
  if (text.length > max) throw bad(field, `${field} cannot exceed ${max} characters`, 'TOO_LONG');
  if (TYPED_PERCENT.test(text)) throw bad(field, 'Write {discount} or {rate} instead of a typed percentage', 'TYPED_PERCENT');
  for (const [, token] of text.matchAll(/\{([^}]*)\}/g)) {
    if (!TOKENS.includes(token)) throw bad(field, `Unknown placeholder {${token}}`, 'BAD_PLACEHOLDER');
  }
  return text;
};

/**
 * The saved banners with a dashboard change applied; fields that were not sent stay as they are.
 * `images`: freshly uploaded pictures by section. A picture can only be uploaded or removed (image: ''), never set to an address.
 */
export const applyBanners = (saved, input, images = {}) => {
  const next = bannersView(saved);
  if (input !== undefined && (input === null || typeof input !== 'object' || Array.isArray(input))) throw bad('banners', 'banners must be an object', 'BAD_BANNERS');
  for (const [name, texts] of Object.entries(BANNER_TEXTS)) {
    const sent = input?.[name] ?? {};
    for (const [key, max] of Object.entries(texts)) {
      for (const lang of LANGS) {
        const field = `${key}${lang}`;
        if (sent[field] !== undefined) next[name][field] = cleanText(sent[field], `${name}.${field}`, max);
      }
    }
    for (const flag of name === 'home' ? ['enabled', 'showCode'] : ['showCode']) {
      if (sent[flag] === undefined) continue;
      if (typeof sent[flag] !== 'boolean') throw bad(`${name}.${flag}`, `${name}.${flag} must be true or false`, 'BAD_FLAG');
      next[name][flag] = sent[flag];
    }
    if (images[name]) next[name].image = images[name];
    else if (sent.image === '') next[name].image = '';
  }
  const average = input?.page?.averageOrder;
  if (average !== undefined) {
    if (!Number.isInteger(average) || average < AVERAGE_ORDER.min || average > AVERAGE_ORDER.max) throw bad('page.averageOrder', 'averageOrder must be a whole number from 1 to 100000', 'BAD_NUMBER');
    next.page.averageOrder = average;
  }
  return next;
};
