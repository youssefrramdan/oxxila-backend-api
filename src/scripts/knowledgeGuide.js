// src/scripts/knowledgeGuide.js: writes one «how it works» guide again from src/data/knowledge/how.js, and adds the
// questions under it that are not there yet. The seed only adds what is missing, so new words for an old guide need this.
// A guide the team edited is left alone.
//   node src/scripts/knowledgeGuide.js deliveries            shows what would change
//   node src/scripts/knowledgeGuide.js deliveries --apply    writes it
import 'dotenv/config';
import mongoose from 'mongoose';
import { howContent } from '../data/knowledge/index.js';
import { howQuestions } from '../data/knowledge/how.js';
import HowGuide from '../models/HowGuide.js';
import KnowledgeEntry from '../models/KnowledgeEntry.js';

const run = async () => {
  const topic = process.argv[2];
  const apply = process.argv.includes('--apply');
  const guide = howContent.find((g) => g.topic === topic);
  if (!guide) throw new Error(`Choose a guide: ${howContent.map((g) => g.topic).join(', ')}`);
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false });
  const saved = await HowGuide.findOne({ topic });
  if (!saved || saved.updatedBy || saved.archivedAt) console.log(!saved ? 'This guide is not in the database: run the seed.' : 'The team changed this guide: left as it is.');
  else {
    console.log('Steps now:   ', saved.steps.map((s) => s.titleAr).join(' | '));
    saved.set(guide);
    console.log('Steps after: ', saved.steps.map((s) => s.titleAr).join(' | '));
    if (apply) await saved.save();
  }
  const questions = howQuestions.filter((x) => x.topic === topic).map(({ key, ...x }) => ({ ...x, product: null, visibility: 'partners', seedKey: `entry:${key}` }));
  const there = new Set((await KnowledgeEntry.find({ seedKey: { $in: questions.map((x) => x.seedKey) } }).select('seedKey').lean()).map((x) => x.seedKey));
  const fresh = questions.filter((x) => !there.has(x.seedKey));
  console.log('New questions:', fresh.map((x) => x.titleAr).join(' | ') || 'none');
  if (apply && fresh.length) {
    const last = await KnowledgeEntry.findOne().sort({ order: -1 }).select('order').lean();
    await KnowledgeEntry.create(fresh.map((x, i) => ({ ...x, order: (last?.order ?? 0) + i + 1 })));
  }
  console.log(apply ? 'Saved.' : 'Nothing was written. Add --apply to save.');
  await mongoose.disconnect();
};

await run();
