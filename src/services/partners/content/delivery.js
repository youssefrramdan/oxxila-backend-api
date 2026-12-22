// src/services/partners/content/delivery.js
//
// The delivery of one task (an accepted content-campaign entry or an accepted PR request):
// rules, state (`refreshDelivery`), deadlines, extension, problem, quit, commitment.
// The top half is pure (tested in test/partnerContent.delivery.test.js); the bottom half uses the database.
// Contract: docs/partners-hub/plans/phase5-api.md §1.3 and §2.
import logger from '../../../config/logger.js';
import CampaignEntry from '../../../models/CampaignEntry.js';
import CommissionTransaction from '../../../models/CommissionTransaction.js';
import Order from '../../../models/Order.js';
import PartnerCampaign from '../../../models/PartnerCampaign.js';
import PartnerContent from '../../../models/PartnerContent.js';
import PrBatch from '../../../models/PrBatch.js';
import PrRequest from '../../../models/PrRequest.js';
import ApiError from '../../../utils/apiError.js';
import { demoOrdersByIds } from '../demo.js';
import { DAY, same } from '../shared.js';


// ── Pure ──

/** States only an action can leave. */
export const STICKY = ['quit', 'cancelled', 'paused', 'missed'];
/** A task that can still receive content. */
export const OPEN_STATES = ['due', 'late', 'changes', 'in_review'];
export const isOpen = (delivery) => Boolean(delivery) && OPEN_STATES.includes(delivery.state);

/** The rule of a task from its campaign / batch: { anyOf, count, deliverDays }. */
export const ruleFor = (kind, parent, doc = null) => {
  if (kind === 'campaign') {
    return { anyOf: parent?.content?.types?.length ? [...parent.content.types] : ['reel'], count: parent?.content?.count ?? 1, deliverDays: parent?.content?.deliverDays ?? 14 };
  }
  const format = doc?.format ?? parent?.content?.min ?? 'reel';
  const deliverDays = parent?.content?.deliverDays ?? 14;
  if (format === 'stories3') return { anyOf: ['story'], count: 3, deliverDays };
  return { anyOf: [format === 'post' ? 'post' : 'reel'], count: 1, deliverDays };
};

export const formatAllowed = (delivery, format) => Boolean(delivery) && delivery.anyOf.includes(format);

/** An item that counts as approved (a vanished post that was approved still counts). */
export const isApprovedItem = (i) => i.status === 'approved' || (i.status === 'gone' && i.gone?.prev === 'approved');

/**
 * What the state, doneAt and onTime of a delivery are right now.
 * items: [{ format, status, late, review: { at }, gone? }] (the linked content, rejected ones left out by the caller).
 */
export const computeState = ({ delivery, receivedAt, items, now = new Date() }) => {
  if (STICKY.includes(delivery.state)) return { state: delivery.state, doneAt: delivery.doneAt ?? null, onTime: delivery.onTime ?? null };
  if (delivery.forced) return { state: 'done', doneAt: delivery.doneAt ?? now, onTime: delivery.onTime ?? null };
  const counted = items.filter((i) => i.status !== 'rejected' && delivery.anyOf.includes(i.format));
  const approved = counted.filter(isApprovedItem).sort((a, b) => +new Date(a.review?.at ?? 0) - +new Date(b.review?.at ?? 0));
  if (approved.length >= delivery.count) {
    const needed = approved.slice(0, delivery.count);
    const last = needed[needed.length - 1];
    return { state: 'done', doneAt: last.review?.at ? new Date(last.review.at) : now, onTime: needed.every((i) => !i.late) };
  }
  if (!receivedAt) return { state: 'waiting_product', doneAt: null, onTime: null };
  if (counted.some((i) => i.status === 'changes')) return { state: 'changes', doneAt: null, onTime: null };
  if (counted.some((i) => ['in_review', 'awaiting_partner'].includes(i.status))) return { state: 'in_review', doneAt: null, onTime: null };
  if (delivery.deliverBy && +now > +new Date(delivery.deliverBy)) return { state: 'late', doneAt: null, onTime: null };
  return { state: 'due', doneAt: null, onTime: null };
};

/** The deadline from the receipt day, the days promised and any extension already added. */
export const deadlineFor = (receivedAt, deliverDays, extensionDays = 0) => new Date(+new Date(receivedAt) + (deliverDays + (extensionDays || 0)) * DAY);

/** Reminder "N days left": once, only while the work is still owed (due / changes). */
export const needsReminder = (delivery, now, reminderDays) =>
  Boolean(delivery.deliverBy) && ['due', 'changes'].includes(delivery.state) && !delivery.remindedAt && +now >= +new Date(delivery.deliverBy) - reminderDays * DAY;

/** deliveryLate once. */
export const needsLateNotice = (delivery) => delivery.state === 'late' && !delivery.lateNotifiedAt;

/**
 * The partner's one extension. Returns the fields to set, or throws 409 ALREADY_EXTENDED / TOO_LATE.
 * Allowed before the deadline or up to 2 days after it.
 */
export const partnerExtension = (delivery, now, extendDays, reason = '') => {
  if (delivery.extension?.partnerUsed) throw new ApiError('You already used your extra time', 409, { code: 'ALREADY_EXTENDED' });
  if (!isOpen(delivery) || !delivery.deliverBy) throw new ApiError('Nothing to extend now', 409, { code: 'BAD_STATE', details: { state: delivery.state } });
  if (+now > +new Date(delivery.deliverBy) + 2 * DAY) throw new ApiError('Too late to ask for more time', 409, { code: 'TOO_LATE' });
  return {
    deliverBy: new Date(+new Date(delivery.deliverBy) + extendDays * DAY),
    extension: { at: now, days: (delivery.extension?.days ?? 0) + extendDays, reason: String(reason || '').slice(0, 300), by: 'partner', partnerUsed: true },
    remindedAt: null,
    lateNotifiedAt: null,
  };
};

/** The team adds 1-30 days any time (also after a late). */
export const adminExtension = (delivery, now, days, note = '') => {
  if (!Number.isInteger(days) || days < 1 || days > 30) throw new ApiError('Days must be between 1 and 30', 400, { code: 'BAD_DAYS' });
  if (!delivery.deliverBy) throw new ApiError('There is no deadline to extend yet', 409, { code: 'BAD_STATE', details: { state: delivery.state } });
  return {
    deliverBy: new Date(+new Date(delivery.deliverBy) + days * DAY),
    extension: { at: now, days: (delivery.extension?.days ?? 0) + days, reason: String(note || '').slice(0, 300), by: 'admin', partnerUsed: Boolean(delivery.extension?.partnerUsed) },
    remindedAt: null,
    lateNotifiedAt: null,
  };
};

/** A problem pauses the task and keeps the time left. */
export const pauseFields = (delivery, now) => ({
  state: 'paused',
  pausedAt: now,
  pausedLeftMs: delivery.deliverBy ? Math.max(0, +new Date(delivery.deliverBy) - +now) : null,
  deliverBy: null,
});

/** The last 6 finished tasks: { done, total, ratio } or null. Tasks: [{ state, onTime, quit, at }]. */
export const commitmentOf = (tasks) => {
  const finished = tasks
    .filter((t) => t.state === 'done' || t.state === 'missed' || (t.state === 'quit' && t.quit?.afterReceipt))
    .sort((a, b) => +new Date(b.at ?? 0) - +new Date(a.at ?? 0))
    .slice(0, 6);
  if (!finished.length) return null;
  const done = finished.filter((t) => t.state === 'done' && t.onTime).length;
  return { done, total: finished.length, ratio: Math.round((done / finished.length) * 100) / 100 };
};

/**
 * A partner who did not answer «هو ده؟»: the task to confirm by itself, or null.
 * Needs `autoConfirmHours` passed and exactly one open task of that format.
 */
export const autoConfirmTask = (content, openTasks, now, hours) => {
  if (content.status !== 'awaiting_partner' || content.match !== 'suggested') return null;
  if (+now < +new Date(content.createdAt) + hours * 3600 * 1000) return null;
  const fits = openTasks.filter((t) => t.anyOf.includes(content.format));
  return fits.length === 1 ? fits[0] : null;
};

const NAMES = {
  ar: { reel: ['ريل', 'ريلز'], post: ['بوست', 'بوستات'], story: ['ستوري', 'ستوري'] },
  en: { reel: ['reel', 'reels'], post: ['post', 'posts'], story: ['story', 'stories'] },
};
/** "ريل واحد", "3 ستوري", "2 من: ريل / بوست". */
export const requiredText = (anyOf, count, lang = 'ar') => {
  const n = NAMES[lang === 'en' ? 'en' : 'ar'];
  if (anyOf.length === 1) {
    const [one, many] = n[anyOf[0]];
    if (count === 1) return lang === 'en' ? `one ${one}` : anyOf[0] === 'story' ? 'ستوري واحدة' : `${one} واحد`;
    return `${count} ${many}`;
  }
  return lang === 'en' ? `${count} of: ${anyOf.map((f) => n[f][0]).join(' / ')}` : `${count} من: ${anyOf.map((f) => n[f][0]).join(' / ')}`;
};

// ── Database ──

const KINDS = { campaign: CampaignEntry, batch: PrRequest };
export const parentModelOf = (kind) => (kind === 'campaign' ? PartnerCampaign : PrBatch);
export const parentIdOf = (kind, doc) => (kind === 'campaign' ? doc.campaign : doc.batch);

/** { kind, doc, parent } for an entry/request id (doc is a mongoose document), or null. */
export const loadTask = async (kind, itemId, { partnerId = null } = {}) => {
  if (!KINDS[kind]) return null;
  const doc = await KINDS[kind].findOne({ _id: itemId, ...(partnerId ? { partner: partnerId } : {}) });
  if (!doc) return null;
  const parent = await parentModelOf(kind).findById(parentIdOf(kind, doc)).lean();
  if (!parent) return null;
  return { kind, doc, parent };
};

const eligible = (kind, doc, parent) => (kind === 'campaign' ? parent.kind === 'content' : true) && ['accepted', 'done'].includes(doc.status);

/** Create the delivery of an accepted task. Returns the delivery or null when the doc is not a task. */
export const ensureDelivery = async (task) => {
  const { kind, doc, parent } = task;
  if (doc.delivery) return doc.delivery;
  if (!eligible(kind, doc, parent)) return null;
  const rule = ruleFor(kind, parent, doc);
  const received = doc.receivedAt ?? null;
  const paid = doc.status === 'done';
  doc.delivery = {
    anyOf: rule.anyOf,
    count: rule.count,
    items: [],
    state: paid ? 'done' : received ? 'due' : 'waiting_product',
    deliverBy: received ? doc.deliverBy ?? deadlineFor(received, rule.deliverDays) : null,
    // already paid by hand (phase 4 «خلص») before the delivery existed
    ...(paid ? { forced: true, doneAt: doc.doneAt ?? new Date() } : {}),
  };
  if (received && !doc.deliverBy) doc.deliverBy = doc.delivery.deliverBy;
  await doc.save();
  return doc.delivery;
};

const loadItems = (delivery) => (delivery.items?.length ? PartnerContent.find({ _id: { $in: delivery.items } }).select('format status late review gone').lean() : []);

/**
 * Work out the state of a task and everything that follows from it: the campaign cash row when it
 * turns done (once; the same row as phase 4 «خلص»), taking it back when a needed item is re-opened,
 * the request becoming done. Saves the doc. Returns the delivery.
 */
export const refreshDelivery = async (task, { now = new Date() } = {}) => {
  const { kind, doc, parent } = task;
  const delivery = await ensureDelivery(task);
  if (!delivery) return null;
  const previous = delivery.state;
  let next;
  if (!['accepted', 'done'].includes(doc.status) && !STICKY.includes(previous)) {
    next = { state: 'cancelled', doneAt: null, onTime: null };
  } else {
    next = computeState({ delivery, receivedAt: doc.receivedAt, items: await loadItems(delivery), now });
  }
  delivery.state = next.state;
  delivery.doneAt = next.doneAt;
  delivery.onTime = next.onTime;
  if (next.state === 'late' || next.state === 'due') {
    // keep the deadline in the doc as the phase 4 field too
    if (delivery.deliverBy) doc.deliverBy = delivery.deliverBy;
  }
  if (next.state === 'done' && previous !== 'done') {
    if (kind === 'campaign' && doc.status !== 'done') {
      const { payEntry } = await import('../campaigns/index.js');
      await payEntry(doc, parent);
    } else if (kind === 'batch' && doc.status === 'accepted') {
      doc.status = 'done';
    }
  }
  if (previous === 'done' && next.state !== 'done' && doc.status === 'done') {
    if (kind === 'campaign') {
      if (doc.award) await CommissionTransaction.updateOne({ _id: doc.award, status: { $ne: 'reversed' } }, { $set: { status: 'reversed', reversedAt: new Date(), note: 'Approved content was re-opened' } });
      doc.status = 'accepted';
      doc.doneAt = null;
    } else {
      doc.status = 'accepted';
    }
  }
  doc.markModified('delivery');
  await doc.save();
  return doc.delivery;
};

/** Tell a task its product arrived (partner «وصلني», or the PR order was delivered). Fresh deadline. */
export const onReceived = async (task, at = new Date()) => {
  const { kind, doc, parent } = task;
  const rule = ruleFor(kind, parent, doc);
  if (!doc.receivedAt) doc.receivedAt = at;
  const delivery = await ensureDelivery(task);
  if (delivery && ['waiting_product', 'due'].includes(delivery.state)) {
    delivery.deliverBy = deadlineFor(doc.receivedAt, rule.deliverDays, delivery.extension?.days ?? 0);
    doc.deliverBy = delivery.deliverBy;
    delivery.remindedAt = null;
    delivery.lateNotifiedAt = null;
    delivery.state = 'due';
    doc.markModified('delivery');
  } else if (!doc.deliverBy) {
    doc.deliverBy = deadlineFor(doc.receivedAt, rule.deliverDays);
  }
  await doc.save();
  return refreshDelivery(task);
};

/** Tasks the partner owes now (open ones), as { kind, item, anyOf, doc, parent }. */
export const openTasksOf = async (partnerId, { format = null } = {}) => {
  const [entries, requests] = await Promise.all([
    CampaignEntry.find({ partner: partnerId, status: { $in: ['accepted', 'done'] }, 'delivery.state': { $in: OPEN_STATES } }),
    PrRequest.find({ partner: partnerId, status: { $in: ['accepted', 'done'] }, 'delivery.state': { $in: OPEN_STATES } }),
  ]);
  const list = [];
  for (const [kind, docs] of [['campaign', entries], ['batch', requests]]) {
    const parents = await parentModelOf(kind).find({ _id: { $in: docs.map((d) => parentIdOf(kind, d)) } }).lean();
    for (const doc of docs) {
      const parent = parents.find((p) => same(p._id, parentIdOf(kind, doc)));
      if (!parent || !doc.delivery) continue;
      if (format && !doc.delivery.anyOf.includes(format)) continue;
      list.push({ kind, item: doc._id, ref: parent._id, anyOf: doc.delivery.anyOf, doc, parent, createdAt: doc.acceptedAt ?? doc.createdAt });
    }
  }
  return list.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
};

/** The partner's latest tasks for the admin page, read as they are stored (nothing is refreshed). */
export const recentTasks = async (partnerId, limit = 20) => {
  const lists = await Promise.all(
    ['campaign', 'batch'].map(async (kind) => {
      const docs = await KINDS[kind].find({ partner: partnerId, delivery: { $ne: null } }).sort({ createdAt: -1 }).limit(limit).lean();
      const parents = await parentModelOf(kind).find({ _id: { $in: docs.map((d) => parentIdOf(kind, d)) } }).select('titleAr titleEn').lean();
      return docs.map((d) => {
        const parent = parents.find((p) => same(p._id, parentIdOf(kind, d)));
        return {
          _id: d._id,
          kind,
          ref: parentIdOf(kind, d),
          titleAr: parent?.titleAr ?? '',
          titleEn: parent?.titleEn ?? '',
          requiredAr: requiredText(d.delivery.anyOf, d.delivery.count, 'ar'),
          requiredEn: requiredText(d.delivery.anyOf, d.delivery.count, 'en'),
          state: d.delivery.state,
          deliverBy: d.delivery.deliverBy ?? null,
          at: d.acceptedAt ?? d.createdAt,
        };
      });
    })
  );
  return lists.flat().sort((a, b) => +new Date(b.at) - +new Date(a.at)).slice(0, limit);
};

/** Every task of a partner (docs with a delivery). */
export const tasksOf = async (partnerId) => {
  const [entries, requests] = await Promise.all([CampaignEntry.find({ partner: partnerId, delivery: { $ne: null } }), PrRequest.find({ partner: partnerId, delivery: { $ne: null } })]);
  const out = [];
  const groups = [['campaign', entries], ['batch', requests]];
  const parentsBy = await Promise.all(groups.map(([kind, docs]) => (docs.length ? parentModelOf(kind).find({ _id: { $in: docs.map((d) => parentIdOf(kind, d)) } }).lean() : [])));
  for (const [i, [kind, docs]] of groups.entries()) {
    const parents = parentsBy[i];
    for (const doc of docs) {
      const parent = parents.find((p) => same(p._id, parentIdOf(kind, doc)));
      if (parent) out.push({ kind, doc, parent });
    }
  }
  return out;
};

const finishedAt = (d) => d.doneAt ?? d.quit?.at ?? d.missedAt ?? null;

/** Commitment of many partners: Map(id → { done, total, ratio } | null). */
export const commitmentMany = async (ids) => {
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  const out = new Map(unique.map((id) => [id, null]));
  if (!unique.length) return out;
  const filter = { partner: { $in: unique }, 'delivery.state': { $in: ['done', 'missed', 'quit'] } };
  const [entries, requests] = await Promise.all([CampaignEntry.find(filter).select('partner delivery').lean(), PrRequest.find(filter).select('partner delivery').lean()]);
  const by = new Map();
  for (const d of [...entries, ...requests]) {
    const list = by.get(String(d.partner)) ?? [];
    list.push({ state: d.delivery.state, onTime: d.delivery.onTime, quit: d.delivery.quit, at: finishedAt(d.delivery) });
    by.set(String(d.partner), list);
  }
  for (const [id, list] of by) out.set(id, commitmentOf(list));
  return out;
};
export const commitment = async (partnerId) => (await commitmentMany([partnerId])).get(String(partnerId)) ?? null;

/** Give every accepted task its delivery (the hourly job, and right after results are sent). */
export const backfillDeliveries = async ({ partnerId = null } = {}) => {
  let made = 0;
  const base = { status: { $in: ['accepted', 'done'] }, delivery: null, ...(partnerId ? { partner: partnerId } : {}) };
  const kinds = ['campaign', 'batch'];
  const found = await Promise.all(kinds.map((kind) => KINDS[kind].find(base)));
  for (const [i, kind] of kinds.entries()) {
    const docs = found[i];
    for (const doc of docs) {
      const parent = await parentModelOf(kind).findById(parentIdOf(kind, doc)).lean();
      if (parent && eligible(kind, doc, parent)) {
        await ensureDelivery({ kind, doc, parent });
        made += 1;
      }
    }
  }
  return made;
};

// ── Actions ──

const must = (cond, message, status, code, details) => {
  if (!cond) throw new ApiError(message, status, { code, ...(details ? { details } : {}) });
};

export const extendByPartner = async (task, settings, reason) => {
  const delivery = await ensureDelivery(task);
  const set = partnerExtension(delivery, new Date(), settings.partnersHub?.content?.extendDays ?? 7, reason);
  Object.assign(delivery, set);
  task.doc.markModified('delivery');
  await task.doc.save();
  return refreshDelivery(task);
};

export const extendByAdmin = async (task, days, note) => {
  const delivery = await ensureDelivery(task);
  Object.assign(delivery, adminExtension(delivery, new Date(), days, note));
  task.doc.markModified('delivery');
  await task.doc.save();
  return refreshDelivery(task);
};

export const markMissed = async (task) => {
  const delivery = await ensureDelivery(task);
  must(delivery.deliverBy && +new Date() > +new Date(delivery.deliverBy), 'The deadline has not passed yet', 409, 'NOT_LATE');
  must(!['done', 'quit', 'cancelled', 'missed'].includes(delivery.state), 'This task is already finished', 409, 'BAD_STATE', { state: delivery.state });
  delivery.state = 'missed';
  delivery.missedAt = new Date();
  task.doc.markModified('delivery');
  await task.doc.save();
  return delivery;
};

/** Partner reports a problem with the product: pauses the task. */
export const reportProblem = async (task, { kind, note, photoId }) => {
  const delivery = await ensureDelivery(task);
  must(delivery, 'Not a task', 409, 'BAD_STATE');
  must(delivery.problem?.state !== 'open', 'A problem is already open', 409, 'PROBLEM_OPEN');
  must(task.doc.receivedAt && ['due', 'late', 'changes'].includes(delivery.state), 'You can report a problem after the product arrives', 409, 'BAD_STATE', { state: delivery.state });
  Object.assign(delivery, pauseFields(delivery, new Date()));
  delivery.problem = { kind, note: String(note || '').slice(0, 500), photo: photoId ?? null, at: new Date(), state: 'open' };
  task.doc.markModified('delivery');
  await task.doc.save();
  return delivery;
};

/** Team answers a problem: 'resend' makes a new zero-value PR order; 'cancel' ends the task. */
export const answerProblem = async (task, { action, note, by = null }) => {
  const { kind, doc, parent } = task;
  const delivery = await ensureDelivery(task);
  must(delivery.problem?.state === 'open', 'There is no open problem', 409, 'NO_OPEN_PROBLEM');
  const now = new Date();
  if (action === 'resend') {
    const items = kind === 'campaign' ? (parent.reward?.bundle ?? []).map((b) => ({ product: b.product, qty: b.qty })) : [{ product: doc.product, qty: 1 }];
    must(items.length && items[0].product, 'There is nothing to resend', 409, 'NOTHING_TO_SEND');
    const { assertPrStock, createPrOrder, syncPrStock } = await import('../../../utils/prOrders.js');
    await assertPrStock(items);
    const order = await createPrOrder({ partnerId: doc.partner, items, pr: { kind, ref: parent._id }, by });
    await syncPrStock(items.map((i) => i.product));
    doc.order = order._id;
    doc.needsAddress = false;
    doc.receivedAt = null;
    doc.deliverBy = null;
    delivery.problem.state = 'resent';
    delivery.problem.newOrder = order._id;
    delivery.state = 'waiting_product';
    delivery.pausedAt = null;
    delivery.pausedLeftMs = null;
    delivery.deliverBy = null;
    delivery.extension = null;
    delivery.remindedAt = null;
    delivery.lateNotifiedAt = null;
  } else {
    delivery.problem.state = 'cancelled';
    delivery.state = 'cancelled';
    doc.status = kind === 'campaign' ? 'cancelled' : 'withdrawn';
    doc.withdrawnAt = now;
    doc.withdrawReason = String(note || 'Cancelled after a product problem').slice(0, 300);
  }
  delivery.problem.answerNote = String(note || '').slice(0, 500);
  delivery.problem.answeredAt = now;
  doc.markModified('delivery');
  await doc.save();
  return delivery;
};

/** Partner stops after receiving the product: counts against the commitment. */
export const quitAfterReceipt = async (task, reason) => {
  const { kind, doc } = task;
  const delivery = await ensureDelivery(task);
  must(doc.receivedAt, 'Use the normal withdraw before the product arrives', 409, 'NOT_RECEIVED');
  must(!['done', 'quit', 'cancelled'].includes(delivery.state), 'This task is already finished', 409, 'BAD_STATE', { state: delivery.state });
  must(String(reason || '').trim().length >= 3, 'Tell us why', 400, 'REASON_REQUIRED');
  delivery.state = 'quit';
  delivery.quit = { at: new Date(), reason: String(reason).trim().slice(0, 300), afterReceipt: true };
  doc.status = 'withdrawn';
  doc.withdrawnAt = new Date();
  doc.withdrawReason = delivery.quit.reason;
  void kind;
  doc.markModified('delivery');
  await doc.save();
  return delivery;
};

/** Phase 4 «خلص» without content: the task is done (kept so a refresh does not undo it). */
export const forceDone = async (task) => {
  const delivery = await ensureDelivery(task);
  if (!delivery) return null;
  delivery.forced = true;
  delivery.state = 'done';
  delivery.doneAt = delivery.doneAt ?? new Date();
  task.doc.markModified('delivery');
  await task.doc.save();
  return delivery;
};

/** Phase 5 hourly steps on tasks: PR order delivered → received, states, reminders, late notices. */
export const refreshAll = async ({ now = new Date(), settings, notify }) => {
  const reminderDays = settings.partnersHub?.content?.reminderDays ?? 3;
  let reminded = 0;
  let lateNotified = 0;
  await backfillDeliveries();
  for (const kind of ['campaign', 'batch']) {
    const docs = await KINDS[kind].find({ delivery: { $ne: null }, 'delivery.state': { $nin: ['done', 'quit', 'cancelled', 'missed'] } });
    for (const doc of docs) {
      try {
        const parent = await parentModelOf(kind).findById(parentIdOf(kind, doc)).lean();
        if (!parent) continue;
        const task = { kind, doc, parent };
        if (!doc.receivedAt && doc.order && doc.delivery.state === 'waiting_product') {
          const order = (await Order.findById(doc.order).select('orderStatus deliveredAt').lean()) ?? (await demoOrdersByIds([doc.order]))[0];
          if (order?.orderStatus === 'delivered') await onReceived(task, order.deliveredAt ?? now);
        }
        const delivery = await refreshDelivery(task, { now });
        if (delivery && needsReminder(delivery, now, reminderDays)) {
          delivery.remindedAt = now;
          doc.markModified('delivery');
          await doc.save();
          reminded += 1;
          await notify?.('reminder', task);
        }
        if (delivery && needsLateNotice(delivery)) {
          delivery.lateNotifiedAt = now;
          doc.markModified('delivery');
          await doc.save();
          lateNotified += 1;
          await notify?.('late', task);
        }
      } catch (error) {
        logger.error(`Delivery refresh failed for ${kind} ${doc._id}: ${error.message}`);
      }
    }
  }
  return { reminded, lateNotified };
};
