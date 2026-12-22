// src/data/knowledge/index.js — the first content of the knowledge center. `npm run seed:knowledge` writes what is missing.
import acneCream from './acneCream.js';
import brandMedia from './brandMedia.js';
import cleanser from './cleanser.js';
import general from './general.js';
import { howGuides, howQuestions, questionTopics } from './how.js';
import howShots from './howShots.js';
import moisturizer from './moisturizer.js';
import serum from './serum.js';
import sunscreen from './sunscreen.js';

export const knowledgeProducts = [cleanser, serum, moisturizer, acneCream, sunscreen];
export const generalEntries = [...general.map((e) => (questionTopics[e.key] ? { ...e, topic: questionTopics[e.key] } : e)), ...howQuestions];
/** The guides with the pictures of their steps. */
export const howContent = howGuides.map((g) => ({
  ...g,
  steps: g.steps.map((s) => {
    const shot = howShots[`${g.topic}-${s.key}`];
    return { ...s, imageAr: shot?.ar ?? null, imageEn: shot?.en ?? null };
  }),
}));
export { brandMedia };
