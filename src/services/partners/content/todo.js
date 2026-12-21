// src/services/partners/content/todo.js
//
// What deliveries add to the partner's home «todo» and the menu badge (/me/home, /me/shell).
import PartnerContent from '../../../models/PartnerContent.js';
import Product from '../../../models/Product.js';
import { pickLang } from '../shared.js';
import { settleWaiting, taskLabel } from './content.js';
import { backfillDeliveries, requiredText, tasksOf } from './delivery.js';


/** [{ kind:'deliver'|'changes'|'confirm_content', ref, type?, title, until?, need?, product? }]
 *  `title` is the campaign / batch the task belongs to, `need` what is owed ("ريل واحد"). */
export const deliveryTodo = async (user, lang = 'ar') => {
  const findWaiting = () => PartnerContent.find({ partner: user._id, status: 'awaiting_partner' }).select('_id task format').lean();
  let [made, waiting, tasks] = await Promise.all([backfillDeliveries({ partnerId: user._id }), findWaiting(), tasksOf(user._id)]);
  if (waiting.length) {
    await settleWaiting(user._id);
    waiting = await findWaiting();
  }
  if (made) tasks = await tasksOf(user._id);
  const todo = [];
  const open = tasks.filter(({ doc }) => ['due', 'late', 'changes'].includes(doc.delivery.state));
  const productId = ({ kind, doc, parent }) => (kind === 'batch' ? doc.product : parent.reward?.bundle?.[0]?.product);
  const ids = open.map(productId).filter(Boolean);
  const [titles, products] = await Promise.all([
    Promise.all(open.map(({ kind, doc, parent }) => (kind === 'campaign' ? pickLang(lang, parent.titleAr, parent.titleEn) : taskLabel(kind, parent, doc)))),
    ids.length ? Product.find({ _id: { $in: ids } }).select('nameAr nameEn name').lean() : [],
  ]);
  const nameOf = (id) => {
    const p = id && products.find((x) => String(x._id) === String(id));
    return p ? pickLang(lang, p.nameAr, p.nameEn) || p.name || null : null;
  };
  for (const [i, task] of open.entries()) {
    const { kind, doc } = task;
    const d = doc.delivery;
    const base = { ref: doc._id, type: kind, title: titles[i], need: requiredText(d.anyOf, d.count, lang), formats: d.anyOf, product: kind === 'campaign' ? nameOf(productId(task)) : null };
    if (['due', 'late'].includes(d.state)) todo.push({ kind: 'deliver', ...base, until: d.deliverBy });
    else todo.push({ kind: 'changes', ...base });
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
