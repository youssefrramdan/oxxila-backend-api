// src/services/partners/content/effect.js — what approving a content will do, in facts the page turns into a sentence.
import PartnerContent from '../../../models/PartnerContent.js';
import { same } from '../shared.js';
import { taskLabel } from './content.js';
import { isApprovedItem, loadTask } from './delivery.js';

/**
 * { task: { label, approved, count, completes } | null, cash, file }. `cash`: the reward that lands now (only when this
 * approval completes a campaign, and only for who may see money). `file`: saved | meta | story | task.
 */
export const approvalEffect = async (c, { money = false, metaOn = false } = {}) => {
  const file = c.file?.state === 'saved' ? 'saved' : c.storyFile ? 'story' : c.platform === 'instagram' && c.mediaUrl && metaOn ? 'meta' : 'task';
  if (!c.task?.item || c.task.kind === 'none') return { task: null, cash: null, file };
  const task = await loadTask(c.task.kind, c.task.item);
  const d = task?.doc?.delivery;
  if (!d) return { task: null, cash: null, file };
  const others = await PartnerContent.find({ _id: { $in: d.items.filter((id) => !same(id, c._id)) } }).select('status format gone').lean();
  const approved = others.filter((i) => d.anyOf.includes(i.format) && isApprovedItem(i)).length + 1;
  const completes = d.anyOf.includes(c.format) && approved >= d.count && !['done', 'quit', 'cancelled'].includes(d.state);
  const cash = task.kind === 'campaign' ? task.parent.reward?.cash ?? 0 : 0;
  return { task: { label: await taskLabel(task.kind, task.parent, task.doc), approved: Math.min(approved, d.count), count: d.count, completes }, cash: money && completes && cash > 0 ? cash : null, file };
};
