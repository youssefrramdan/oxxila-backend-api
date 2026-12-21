// src/services/partners/campaigns/cards.js — the campaign and batch cards a partner sees.
import { baseRateFor, roundMoney } from '../program.js';
import { DAY, pickLang } from '../shared.js';
import { productImage, productName } from './basics.js';

// ── Cards (what the partner sees) ──

const daysLeft = (date, now = new Date()) => (date ? Math.max(0, Math.ceil((+new Date(date) - +now) / DAY)) : null);

const cardState = (status) => (status === 'running' ? 'running' : status === 'closed' ? 'closed' : 'open');

/**
 * `campaignCard` for a campaign. ctx: { lang, products (Map), entry, taken, settings, user, money }.
 * `money: false` leaves the cash out (admin preview for a limited admin).
 */
export const campaignCard = (c, { lang = 'ar', products, entry = null, taken = 0, settings = null, user = null, money = true } = {}) => {
  const now = new Date();
  const isBoost = c.kind === 'boost';
  const baseRate = isBoost && user && settings ? baseRateFor(user, settings) : null;
  return {
    _id: c._id,
    type: 'campaign',
    kind: c.kind,
    title: pickLang(lang, c.titleAr, c.titleEn),
    desc: pickLang(lang, c.descAr, c.descEn),
    titleAr: c.titleAr,
    titleEn: c.titleEn,
    descAr: c.descAr,
    descEn: c.descEn,
    coverImage: c.coverImage ?? null,
    reward: {
      ...(money ? { cash: c.reward?.cash ?? 0 } : {}),
      bundle: (c.reward?.bundle ?? []).map((b) => ({ name: productName(products?.get(String(b.product)), lang), image: productImage(products?.get(String(b.product))), qty: b.qty })),
      productChoice: 0,
    },
    places: c.places ?? null,
    placesLeft: c.places ? Math.max(0, c.places - taken) : null,
    applyUntil: c.applyUntil ?? null,
    daysLeft: daysLeft(c.applyUntil, now),
    resultAt: c.resultAt ?? null,
    shipAt: c.shipAt ?? null,
    boost: isBoost
      ? {
          extraRate: c.boost.extraRate,
          products: (c.boost.products ?? []).map((id) => ({ name: productName(products?.get(String(id)), lang), image: productImage(products?.get(String(id))) })),
          baseRate,
          rate: baseRate == null ? null : roundMoney(baseRate + c.boost.extraRate),
        }
      : null,
    state: cardState(c.status),
    mine: entry ? { _id: entry._id, status: entry.status, source: entry.source } : null,
    invite: entry?.status === 'invited' ? { message: entry.invite?.message ?? '', reservedUntil: entry.invite?.reservedUntil ?? null } : null,
  };
};

/** `campaignCard` for a PR batch. */
export const batchCard = (b, { lang = 'ar', request = null, taken = 0, products = null } = {}) => {
  const now = new Date();
  const units = b.products.reduce((n, l) => n + l.units, 0);
  return {
    _id: b._id,
    type: 'batch',
    kind: 'product',
    number: b.number,
    title: pickLang(lang, b.titleAr, b.titleEn),
    desc: pickLang(lang, b.descAr, b.descEn),
    titleAr: b.titleAr,
    titleEn: b.titleEn,
    descAr: b.descAr,
    descEn: b.descEn,
    coverImage: b.coverImage ?? null,
    reward: { cash: 0, bundle: products ? b.products.filter((l) => l.units > 0).map((l) => ({ name: productName(products.get(String(l.product)), lang), image: productImage(products.get(String(l.product))), qty: 1 })) : [], productChoice: b.products.filter((l) => l.units > 0).length },
    places: units,
    placesLeft: Math.max(0, units - taken),
    applyUntil: b.closesAt ?? null,
    daysLeft: daysLeft(b.closesAt, now),
    resultAt: b.resultAt ?? null,
    shipAt: b.shipAt ?? null,
    boost: null,
    state: cardState(b.status === 'sent' || b.status === 'done' ? 'running' : b.status),
    mine: request ? { _id: request._id, status: request.status, source: request.source } : null,
    invite: request?.status === 'invited' ? { message: request.invite?.message ?? '', reservedUntil: request.invite?.reservedUntil ?? null } : null,
  };
};
