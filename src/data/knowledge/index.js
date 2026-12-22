// src/data/knowledge/index.js — the first content of the knowledge center. `npm run seed:knowledge` writes what is missing.
import acneCream from './acneCream.js';
import brandMedia from './brandMedia.js';
import cleanser from './cleanser.js';
import general from './general.js';
import moisturizer from './moisturizer.js';
import serum from './serum.js';
import sunscreen from './sunscreen.js';

export const knowledgeProducts = [cleanser, serum, moisturizer, acneCream, sunscreen];
export const generalEntries = general;
export { brandMedia };
