// src/services/partnerContent/todo.js
//
// What deliveries add to the partner's home «todo» and the menu badge (/me/home, /me/shell).
import PartnerContent from '../../models/PartnerContent.js';
import { backfillDeliveries, tasksOf } from './delivery.js';
import { settleWaiting, taskLabel } from './content.js';

const pick = (lang, ar, en) => (lang === 'en' ? en || ar : ar || en);

/** [{ kind:'deliver'|'changes'|'confirm_content', ref, type?, title, until? }] */
export const deliveryTodo = async (user, lang = 'ar') => {
  const findWaiting = () => PartnerContent.find({ partner: user._id, status: 'awaiting_partner' }).select('_id task format').lean();
  let [made, waiting, tasks] = await Promise.all([backfillDeliveries({ partnerId: user._id }), findWaiting(), tasksOf(user._id)]);
  if (waiting.length) {
    await settleWaiting(user._id);
    waiting = await findWaiting();
  }
  if (made) tasks = await tasksOf(user._id);
  const todo = [];
  const titles = await Promise.all(tasks.map(({ kind, doc, parent }) => (kind === 'campaign' ? pick(lang, parent.titleAr, parent.titleEn) : taskLabel(kind, parent, doc))));
  for (const [i, { kind, doc }] of tasks.entries()) {
    const d = doc.delivery;
    const title = titles[i];
    if (['due', 'late'].includes(d.state)) todo.push({ kind: 'deliver', ref: doc._id, type: kind, title, until: d.deliverBy });
    else if (d.state === 'changes') todo.push({ kind: 'changes', ref: doc._id, type: kind, title });
  }
  for (const c of waiting) todo.push({ kind: 'confirm_content', ref: c._id, title: c.format });
  return todo;
};

/** Menu badge: tasks to deliver + changes + «هو ده؟» waiting. */
export const deliveryCount = async (user) => {
  const [tasks, waiting] = await Promise.all([
    tasksOf(user._id),
    PartnerContent.countDocuments({ partner: user._id, status: 'awaiting_partner' }),
  ]);
  const open = tasks.filter(({ doc }) => ['due', 'late', 'changes'].includes(doc.delivery.state)).length;
  return open + waiting;
};
