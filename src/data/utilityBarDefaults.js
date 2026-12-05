// src/data/utilityBarDefaults.js
import { UTILITY_BAR_PROMOS_SEED } from './websiteContentDefaults.js';

/** Rotating utility-bar slides seeded into SiteSettings (English + Arabic). */
export const UTILITY_BAR_SEED = {
  rotateIntervalSeconds: 6,
  promos: UTILITY_BAR_PROMOS_SEED.map((promo) => ({
    ...promo,
    title: promo.titleEn,
    subtitle: promo.subtitleEn,
  })),
};
