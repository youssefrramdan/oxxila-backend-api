// src/controllers/partners/campaignsAdmin.controller.js
//
// Phase 4, the team's campaigns: list, create / edit, open / close / reopen / cancel / finish / clone,
// the applicants and their decisions, sending the results, invitations, paying a finished content entry.
// Money fields (cash, cost, amount, budget, used) are only for admins who can read `partnerPayouts`.
import asyncHandler from 'express-async-handler';
import CampaignEntry from '../../models/CampaignEntry.js';
import CommissionTransaction from '../../models/CommissionTransaction.js';
import PartnerCampaign from '../../models/PartnerCampaign.js';
import User from '../../models/User.js';
import { assertCampaignBudget, choosing, placesHeld } from '../../services/partners/budget.js';
import { notifyTeam } from '../../services/partners/content/content.js';
import { standing } from '../../services/partners/ledger.js';
import { assertBundleStock, assertCanOpen, campaignCard, campaignCounts, campaignPartner, campaignPeople, goLive, loadProducts, mayApply, opensLater, orderBriefs, partnerRefs, payEntry, placesTaken, productRef, releaseOrder, sendCampaignResults, stockNumbers, tell, campaignParams } from '../../services/partners/campaigns/index.js';
import { forceDone, loadTask } from '../../services/partners/content/delivery.js';
import { tierIndex, sortedTiers, withTierNames } from '../../services/partners/levels.js';
import { canDecidePayouts, canSeePartnerMoney } from '../../services/partners/permissions.js';
import { getPartnerSettings, isPartner, roundMoney } from '../../services/partners/program.js';
import { pick } from '../../services/partners/shared.js';
import { diffFields, recordAdminActivity } from '../../utils/adminActivity.js';
import ApiError from '../../utils/apiError.js';
import sendResponse from '../../utils/apiResponse.js';
import { assertPrStock } from '../../utils/prOrders.js';

const FIELDS = ['kind', 'titleAr', 'titleEn', 'descAr', 'descEn', 'goalAr', 'goalEn', 'dos', 'donts', 'coverImage', 'exampleUrl', 'content', 'sales', 'boost', 'places', 'reward', 'budget', 'audience', 'minTier', 'partners', 'openAt', 'applyUntil', 'resultAt', 'shipAt', 'startsAt', 'endsAt'];
const TEXT = ['titleAr', 'titleEn', 'descAr', 'descEn', 'goalAr', 'goalEn', 'dos', 'donts', 'coverImage', 'exampleUrl'];
const DATES = ['applyUntil', 'resultAt', 'shipAt', 'startsAt', 'endsAt'];
const AUDIENCE = ['audience', 'minTier', 'partners'];
const log = (req, action, c, summary, changes = null) => recordAdminActivity(req, { tab: 'partners', action, resourceType: 'partnerCampaign', resourceId: c._id, resourceLabel: c.titleEn, summary, changes });
/** Who may set money and approve a campaign before it goes live. */
const canSetMoney = canDecidePayouts;
/** What a campaign can cost, for the activity log. */
const terms = (c) => ({ places: c.places ?? null, cash: c.reward?.cash ?? null, products: (c.reward?.bundle ?? []).map((b) => `${b.product} × ${b.qty}`).join(', '), budgetCash: c.kind === 'boost' ? c.boost?.budget ?? null : c.budget?.cash ?? null, budgetUnits: c.budget?.units ?? null, extraRate: c.boost?.extraRate ?? null, openAt: c.openAt ? new Date(c.openAt).toISOString() : null, endsAt: c.endsAt ? new Date(c.endsAt).toISOString() : null });
const clamp = (text, n) => String(text || '').slice(0, n);

const find = async (id) => {
  const c = await PartnerCampaign.findById(id);
  if (!c) throw new ApiError('Campaign not found', 404, { code: 'NOT_FOUND' });
  return c;
};

const badState = (c, action) => new ApiError(`A ${c.status} campaign cannot ${action}`, 409, { code: 'BAD_STATE', details: { status: c.status } });

// ── Shapes ──

const need = (c) => ({
  ...(c.kind === 'content' ? { content: { types: c.content?.types ?? [], count: c.content?.count ?? 1, minSeconds: c.content?.minSeconds ?? null, maxSeconds: c.content?.maxSeconds ?? null, tag: c.content?.tag, adLabel: c.content?.adLabel, deliverDays: c.content?.deliverDays } } : {}),
  ...(c.kind === 'sales' ? { sales: { metric: c.sales?.metric, target: c.sales?.target, days: c.sales?.days } } : {}),
  ...(c.kind === 'boost' ? { boost: { extraRate: c.boost?.extraRate } } : {}),
});

const bundleView = (c, products, left) => (c.reward?.bundle ?? []).map((b) => ({ product: productRef(products.get(String(b.product)), left), qty: b.qty }));

/** Units held from the store for this campaign now. */
const heldFor = (c, left) => {
  const lines = (c.reward?.bundle ?? []).map((b) => left?.get(String(b.product))?.usedBy.find((u) => u.kind === 'campaign' && String(u.ref) === String(c._id))?.reserved ?? 0);
  return lines.reduce((n, x) => n + x, 0);
};

const NO_TASKS = { total: 0, done: 0, received: 0, review: 0, late: 0, nextBy: null };

/**
 * Map(campaignId → tasks): chosen partners; those who delivered (or reached the target); got the product;
 * sent content that waits for a review; are late; and the nearest date someone still has to deliver by.
 */
const taskProgress = async (campaigns) => {
  const rows = await CampaignEntry.aggregate([
    { $match: { campaign: { $in: campaigns.map((c) => c._id) }, status: { $in: ['accepted', 'done'] } } },
    { $group: { _id: '$campaign', total: { $sum: 1 }, done: { $sum: { $cond: [{ $or: [{ $eq: ['$status', 'done'] }, { $eq: ['$delivery.state', 'done'] }] }, 1, 0] } },
      received: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$receivedAt', null] }, null] }, 1, 0] } },
      review: { $sum: { $cond: [{ $eq: ['$delivery.state', 'in_review'] }, 1, 0] } },
      late: { $sum: { $cond: [{ $in: ['$delivery.state', ['late', 'missed']] }, 1, 0] } },
      nextBy: { $min: { $cond: [{ $in: ['$delivery.state', ['due', 'changes']] }, '$delivery.deliverBy', null] } },
    } },
  ]);
  return new Map(rows.map(({ _id, ...r }) => [String(_id), r]));
};

/** Map(campaignId → EGP its partners got, after what was taken back). */
const paidFor = async (campaigns) => {
  const rows = await CommissionTransaction.aggregate([
    { $match: { campaign: { $in: campaigns.map((c) => c._id) }, kind: { $in: ['campaign', 'reversal'] }, status: { $ne: 'reversed' } } },
    { $group: { _id: '$campaign', amount: { $sum: '$amount' } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), roundMoney(r.amount)]));
};

const listItem = (c, { counts, products, left, money, tasks, paid }) => ({
  _id: c._id,
  kind: c.kind,
  titleAr: c.titleAr,
  titleEn: c.titleEn,
  descAr: c.descAr,
  descEn: c.descEn,
  coverImage: c.coverImage ?? null,
  status: c.status,
  places: c.places ?? null,
  counts: counts ?? { applied: 0, accepted: 0, declined: 0, undecided: 0, invited: 0 },
  reward: { ...(money ? { cash: c.reward?.cash ?? 0 } : {}), bundle: bundleView(c, products, left) },
  need: need(c),
  held: heldFor(c, left),
  tasks: tasks?.get(String(c._id)) ?? NO_TASKS,
  doneAt: c.doneAt ?? null,
  approval: c.approval ? { state: c.approval.state, askedAt: c.approval.askedAt, note: c.approval.note } : null,
  ...(money ? { paid: c.kind === 'boost' ? c.boost.used ?? 0 : paid?.get(String(c._id)) ?? 0, budget: { cash: (c.kind === 'boost' ? c.boost.budget : c.budget?.cash) ?? null, units: c.budget?.units ?? null } } : {}),
  openAt: c.openAt ?? null,
  applyUntil: c.applyUntil ?? null,
  resultAt: c.resultAt ?? null,
  startsAt: c.startsAt ?? null,
  endsAt: c.endsAt ?? null,
  boost: c.kind === 'boost' ? { extraRate: c.boost.extraRate, ...(money ? { budget: c.boost.budget ?? null, used: c.boost.used ?? 0 } : {}), products: (c.boost.products ?? []).map((id) => productRef(products.get(String(id)), left)) } : null,
});

const fullView = (c, ctx) => ({
  ...listItem(c, ctx),
  goalAr: c.goalAr,
  goalEn: c.goalEn,
  dos: c.dos ?? [],
  donts: c.donts ?? [],
  exampleUrl: c.exampleUrl ?? null,
  content: c.content ?? null,
  sales: c.sales ?? null,
  audience: c.audience,
  minTier: c.minTier ?? null,
  partners: (c.partners ?? []).map((p) => p._id ?? p),
  shipAt: c.shipAt ?? null,
  openedAt: c.openedAt ?? null,
  resultSentAt: c.resultSentAt ?? null,
  createdAt: c.createdAt,
});

const context = async (campaigns, money) => {
  const ids = campaigns.flatMap((c) => [...(c.reward?.bundle ?? []).map((b) => b.product), ...(c.boost?.products ?? [])]);
  const products = await loadProducts(ids);
  const left = ids.length ? await stockNumbers({ products: [...products.keys()] }) : new Map();
  const counts = await campaignCounts(campaigns.map((c) => c._id));
  return { products, left, counts, money, tasks: await taskProgress(campaigns), paid: money ? await paidFor(campaigns) : null };
};

const view = async (c, money, full = false) => {
  const ctx = await context([c], money);
  const base = { counts: ctx.counts.get(String(c._id)), products: ctx.products, left: ctx.left, money, tasks: ctx.tasks, paid: ctx.paid };
  return full ? fullView(c, base) : listItem(c, base);
};

/** The exact card the partner gets (admin preview). */
const previewOf = async (c, money) => {
  const ctx = await context([c], money);
  const settings = await getPartnerSettings();
  return campaignCard(c, { lang: 'ar', products: ctx.products, taken: await placesTaken(c._id), settings, money });
};

// ── Body ──

/** Validate and clean the body for the campaign's state; throws 409 NOT_EDITABLE for locked fields. */
const applyBody = async (req, c, body) => {
  const money = canSetMoney(req);
  const patch = pick(body, FIELDS);
  let allowed;
  if (c.status === 'draft') allowed = FIELDS;
  else if (c.status === 'review') throw new ApiError('This campaign waits for approval. Take it back to a draft to change it', 409, { code: 'IN_REVIEW' });
  else if (c.status === 'scheduled') throw new ApiError('This campaign waits for its opening time. Take it back to a draft to change it', 409, { code: 'SCHEDULED' });
  else if (c.status === 'open' || c.status === 'closed') allowed = [...TEXT, ...DATES, 'places', ...AUDIENCE];
  else if (c.status === 'running') allowed = c.kind === 'boost' ? [...TEXT, 'endsAt', ...AUDIENCE] : TEXT;
  else throw new ApiError(`A ${c.status} campaign cannot be edited`, 409, { code: 'NOT_EDITABLE' });
  const locked = Object.keys(patch).filter((k) => !allowed.includes(k));
  if (locked.length) throw new ApiError('These fields cannot change any more', 409, { code: 'NOT_EDITABLE', details: locked });

  // Money fields need the right to set money; without it the old values stay.
  if (!money) {
    if (patch.reward) patch.reward = { ...patch.reward, cash: c.reward?.cash ?? 0 };
    if (patch.boost) patch.boost = { ...patch.boost, budget: c.boost?.budget ?? null };
    delete patch.budget;
    // What was approved is what runs: a live campaign grows only with the same right.
    const longer = c.status === 'running' && patch.endsAt && c.endsAt && +new Date(patch.endsAt) > +new Date(c.endsAt);
    if (c.status !== 'draft' && ((patch.places ?? 0) > (c.places ?? 0) || longer)) throw new ApiError('Someone who approves money has to make it bigger or longer', 403, { code: 'NEEDS_APPROVAL' });
  }
  if (patch.boost) patch.boost = { ...patch.boost, used: c.boost?.used ?? 0 };
  const kind = patch.kind ?? c.kind;
  if (patch.kind || c.isNew) {
    if (kind !== 'content') patch.content = null;
    if (kind !== 'sales') patch.sales = null;
    if (kind !== 'boost') patch.boost = null;
    if (kind === 'boost') {
      patch.places = null;
      patch.reward = { cash: 0, bundle: [] };
    }
  }
  if (patch.places != null && c.status !== 'draft') {
    const accepted = await placesHeld(c._id);
    if (patch.places < accepted) throw new ApiError('There are more chosen partners than places', 409, { code: 'PLACES_BELOW_ACCEPTED', details: { accepted } });
  }
  if (patch.audience === 'some' && !(patch.partners ?? c.partners).length) throw new ApiError('Choose at least one partner', 400, { code: 'NO_PARTNERS' });
  if (patch.audience === 'minTier' && !(patch.minTier ?? c.minTier)) throw new ApiError('Choose the minimum level', 400, { code: 'NO_TIER' });
  for (const key of ['titleAr', 'titleEn']) if (patch[key] !== undefined) patch[key] = clamp(patch[key], 80);
  for (const f of ['openAt', ...DATES]) if (patch[f] === '') patch[f] = null;
  return patch;
};

// ── Endpoints ──

/** @route GET /api/v1/partners/campaigns?status=active|done|all&kind= */
export const listCampaigns = asyncHandler(async (req, res) => {
  const money = canSeePartnerMoney(req);
  const { status = 'active', kind } = req.query;
  const filter = { ...(kind ? { kind } : {}), ...(status === 'active' ? { status: { $in: ['draft', 'review', 'scheduled', 'open', 'closed', 'running'] } } : status === 'done' ? { status: { $in: ['done', 'cancelled'] } } : {}) };
  const rows = await PartnerCampaign.find(filter).sort({ createdAt: -1 }).lean();
  const ctx = await context(rows, money);
  sendResponse(res, { message: 'Campaigns', data: { rows: rows.map((c) => listItem(c, { counts: ctx.counts.get(String(c._id)), products: ctx.products, left: ctx.left, money, tasks: ctx.tasks, paid: ctx.paid })) } });
});

/** @route GET /api/v1/partners/campaigns/:id */
export const getCampaign = asyncHandler(async (req, res) => {
  const money = canSeePartnerMoney(req);
  const c = await find(req.params.id);
  const data = await view(c.toObject(), money, true);
  const places = c.places ?? 0;
  const audience = await User.find({ _id: { $in: c.partners } }).select('name referralCode').lean();
  data.partners = audience.map((u) => ({ _id: u._id, name: u.name, code: u.referralCode ?? null }));
  data.preview = await previewOf(c.toObject(), money);
  data.cost = {
    ...(money ? { max: roundMoney(places * (c.reward?.cash ?? 0)), chosen: roundMoney(data.counts.accepted * (c.reward?.cash ?? 0)) } : {}),
    bundleUnits: (c.reward?.bundle ?? []).reduce((n, b) => n + b.qty * places, 0),
  };
  sendResponse(res, { message: 'Campaign', data });
});

/** Approves it: open now (a boost starts), or left to open by itself at its time. */
const doOpen = async (c, req) => {
  const approval = { state: 'approved', askedBy: c.approval?.askedBy ?? null, askedAt: c.approval?.askedAt ?? null, by: req.user._id, at: new Date() };
  // Pressing «open» on one that already waits for its time means now.
  if (c.status === 'scheduled' || !opensLater(c)) return goLive(c, approval);
  await assertCanOpen(c);
  c.status = 'scheduled';
  c.approval = approval;
  return c.save();
};

/** Without the right to approve money, «open» sends the campaign to those who have it. */
const askApproval = async (c, req) => {
  await assertCanOpen(c);
  c.status = 'review';
  c.approval = { state: 'waiting', askedBy: req.user._id, askedAt: new Date() };
  await c.save();
  void notifyTeam(`حملة مستنية اعتماد: ${c.titleAr}`, [`${req.user.name} جهّز حملة «${c.titleAr}» ومستنية اعتمادك قبل ما تتفتح للشركاء.`], { path: `/partners/campaigns/${c._id}`, permission: 'partnerPayouts' });
};
const openOrAsk = async (c, req) => {
  if (canSetMoney(req)) await doOpen(c, req);
  else await askApproval(c, req);
  return c.status !== 'review';
};

/** One change at a time: two approvals, or an edit during one, never mix. */
const alone = async (req, fn) => {
  await find(req.params.id);
  return choosing(req.params.id, fn);
};

/** @route POST /api/v1/partners/campaigns[?open=1] */
export const createCampaign = asyncHandler(async (req, res) => {
  const c = new PartnerCampaign({ kind: req.body.kind, titleAr: clamp(req.body.titleAr, 80), titleEn: clamp(req.body.titleEn, 80), createdBy: req.user._id });
  Object.assign(c, await applyBody(req, c, req.body));
  if (!canSetMoney(req) && c.reward) c.reward.cash = 0;
  await c.save();
  if (req.query.open === '1' || req.query.open === 'true') {
    try {
      await openOrAsk(c, req);
    } catch (error) {
      await c.deleteOne();
      throw error;
    }
  }
  log(req, 'create', c, `Created campaign "${c.titleEn}"`);
  sendResponse(res, { statusCode: 201, message: 'Campaign created', data: await view(c.toObject(), canSeePartnerMoney(req), true) });
});

/** @route PUT /api/v1/partners/campaigns/:id */
export const updateCampaign = asyncHandler((req, res) => alone(req, async () => {
  const c = await find(req.params.id);
  const before = terms(c);
  const patch = await applyBody(req, c, req.body);
  Object.assign(c, patch);
  if (!['draft', 'cancelled', 'done'].includes(c.status)) assertCampaignBudget(c);
  if (['open', 'closed'].includes(c.status) && c.kind !== 'boost' && (patch.places != null || patch.reward)) await assertBundleStock(c);
  await c.save();
  log(req, 'update', c, `Updated campaign "${c.titleEn}"`, diffFields(before, terms(c)));
  sendResponse(res, { message: 'Campaign saved', data: await view(c.toObject(), canSeePartnerMoney(req), true) });
}));

/** @route DELETE /api/v1/partners/campaigns/:id — drafts only. */
export const deleteCampaign = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  if (c.status !== 'draft') throw badState(c, 'be deleted');
  await CampaignEntry.deleteMany({ campaign: c._id });
  await c.deleteOne();
  log(req, 'delete', c, `Deleted campaign "${c.titleEn}"`);
  sendResponse(res, { message: 'Campaign deleted' });
});

/** @route POST /api/v1/partners/campaigns/:id/open — opens or approves it; from someone who cannot approve money, asks for the approval. */
export const openCampaign = asyncHandler((req, res) => alone(req, async () => {
  const c = await find(req.params.id);
  if (c.status === 'review' && !canSetMoney(req)) throw new ApiError('This campaign waits for approval', 409, { code: 'IN_REVIEW' });
  if (!['draft', 'review', 'scheduled'].includes(c.status)) throw badState(c, 'open');
  if (c.status === 'scheduled' && !canSetMoney(req)) throw new ApiError('Someone who approves money has to open it early', 403, { code: 'NEEDS_APPROVAL' });
  const approving = c.status === 'review';
  const opened = await openOrAsk(c, req);
  log(req, opened ? 'activate' : 'update', c, `${!opened ? 'Sent for approval' : c.status === 'scheduled' ? 'Scheduled' : approving ? 'Approved and opened' : 'Opened'} campaign "${c.titleEn}"`, opened ? { approved: { from: null, to: terms(c) } } : null);
  sendResponse(res, { message: !opened ? 'Sent for approval' : c.status === 'scheduled' ? 'Campaign scheduled' : 'Campaign opened', data: await view(c.toObject(), canSeePartnerMoney(req), true) });
}));

/** @route POST /api/v1/partners/campaigns/:id/return { note? } — a campaign that waits (for approval or for its time) goes back to a draft. */
export const returnCampaign = asyncHandler((req, res) => alone(req, async () => {
  const c = await find(req.params.id);
  if (!['review', 'scheduled'].includes(c.status)) throw badState(c, 'go back to a draft');
  const asked = c.status === 'review';
  c.status = 'draft';
  // Taken back by the team, or sent back by whoever approves with what to change.
  c.approval = asked && canSetMoney(req) ? { state: 'returned', askedBy: c.approval?.askedBy ?? null, askedAt: c.approval?.askedAt ?? null, by: req.user._id, at: new Date(), note: clamp(req.body?.note, 300) } : null;
  await c.save();
  log(req, 'update', c, `Sent campaign "${c.titleEn}" back to a draft`);
  sendResponse(res, { message: 'Back to a draft', data: await view(c.toObject(), canSeePartnerMoney(req), true) });
}));

/** @route PUT /api/v1/partners/campaigns/:id/budget { cash?, units? } — any time before it ends. */
export const setCampaignBudget = asyncHandler((req, res) => alone(req, async () => {
  const c = await find(req.params.id);
  if (['done', 'cancelled'].includes(c.status)) throw badState(c, 'change its budget');
  const before = terms(c);
  const { cash = null, units = null } = req.body;
  if (c.kind === 'boost') {
    const used = c.boost.used || 0;
    if (cash != null && cash < used) throw new ApiError('More than that is already used', 409, { code: 'BELOW_USED', details: { used } });
    // Only this field: a sale may add to `used` at this moment.
    await PartnerCampaign.updateOne({ _id: c._id }, { $set: { 'boost.budget': cash } });
    c.boost.budget = cash;
  } else {
    c.budget = { cash, units };
    assertCampaignBudget(c);
    await PartnerCampaign.updateOne({ _id: c._id }, { $set: { budget: { cash, units } } });
  }
  log(req, 'update', c, `Changed the budget of "${c.titleEn}"`, diffFields(before, terms(c)));
  sendResponse(res, { message: 'Budget saved', data: await view(c.toObject(), true, true) });
}));

/** @route POST /api/v1/partners/campaigns/:id/close */
export const closeCampaign = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  if (c.status !== 'open') throw badState(c, 'close');
  c.status = 'closed';
  await c.save();
  log(req, 'update', c, `Closed applications of "${c.titleEn}"`);
  sendResponse(res, { message: 'Applications closed', data: await view(c.toObject(), canSeePartnerMoney(req), true) });
});

/** @route POST /api/v1/partners/campaigns/:id/reopen */
export const reopenCampaign = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  if (c.status !== 'closed') throw badState(c, 'reopen');
  if (c.applyUntil && +new Date(c.applyUntil) <= Date.now()) throw new ApiError('The apply date has passed: move it first', 409, { code: 'APPLY_DATE_PASSED' });
  c.status = 'open';
  await c.save();
  log(req, 'update', c, `Reopened applications of "${c.titleEn}"`);
  sendResponse(res, { message: 'Applications open again', data: await view(c.toObject(), canSeePartnerMoney(req), true) });
});

/** @route POST /api/v1/partners/campaigns/:id/cancel — before it runs. Entries and invitations are cancelled. */
export const cancelCampaign = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  if (!['draft', 'review', 'scheduled', 'open', 'closed'].includes(c.status)) throw badState(c, 'be cancelled');
  const entries = await CampaignEntry.find({ campaign: c._id, status: { $in: ['invited', 'applied', 'accepted'] } });
  for (const e of entries) {
    if (e.order) await releaseOrder(e).catch(() => {});
    e.status = 'cancelled';
    e.needsAddress = false;
    await e.save();
  }
  c.status = 'cancelled';
  c.doneAt = new Date();
  await c.save();
  log(req, 'cancel', c, `Cancelled campaign "${c.titleEn}"`);
  sendResponse(res, { message: 'Campaign cancelled', data: await view(c.toObject(), canSeePartnerMoney(req), true) });
});

/** @route POST /api/v1/partners/campaigns/:id/finish — by hand. */
export const finishCampaign = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  if (c.status !== 'running') throw badState(c, 'finish');
  c.status = 'done';
  c.doneAt = new Date();
  await c.save();
  log(req, 'update', c, `Finished campaign "${c.titleEn}"`);
  sendResponse(res, { message: 'Campaign finished', data: await view(c.toObject(), canSeePartnerMoney(req), true) });
});

/** @route POST /api/v1/partners/campaigns/:id/clone — a new draft with the same content. */
export const cloneCampaign = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  const copy = c.toObject();
  delete copy._id;
  delete copy.createdAt;
  delete copy.updatedAt;
  const clone = await PartnerCampaign.create({
    ...copy,
    titleAr: clamp(`${c.titleAr} (نسخة)`, 80),
    titleEn: clamp(`${c.titleEn} (copy)`, 80),
    status: 'draft',
    approval: null,
    // A copy of a sample or starter campaign is a normal one.
    demo: false,
    seedKey: null,
    openedAt: null,
    resultSentAt: null,
    doneAt: null,
    openAt: null,
    applyUntil: null,
    resultAt: null,
    shipAt: null,
    startsAt: null,
    endsAt: null,
    boost: copy.boost ? { ...copy.boost, used: 0 } : null,
    createdBy: req.user._id,
  });
  log(req, 'create', clone, `Cloned campaign "${c.titleEn}"`);
  sendResponse(res, { statusCode: 201, message: 'Campaign cloned', data: await view(clone.toObject(), canSeePartnerMoney(req), true) });
});

// ── Entries ──

const effectiveStatus = (e) => (e.status === 'applied' && e.decision ? e.decision : e.status);

/** @route GET /api/v1/partners/campaigns/:id/entries */
export const listEntries = asyncHandler(async (req, res) => {
  const money = canSeePartnerMoney(req);
  const c = await find(req.params.id);
  const { status, sort = 'date' } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const filter = { campaign: c._id };
  if (status === 'undecided') Object.assign(filter, { status: 'applied', decision: null });
  else if (status && status !== 'all') filter.status = status;
  const all = await CampaignEntry.find(filter).lean();
  const [refs, briefs, awards, counts] = await Promise.all([
    partnerRefs(all.map((e) => e.partner)),
    orderBriefs(all.map((e) => e.order)),
    CommissionTransaction.find({ _id: { $in: all.map((e) => e.award).filter(Boolean) } }).select('amount status voidedAt').lean(),
    campaignCounts([c._id]),
  ]);
  const settings = await getPartnerSettings();
  const tiers = sortedTiers(settings);
  const keyed = all.map((e) => ({ e, ref: refs.get(String(e.partner)) }));
  if (sort === 'sales') keyed.sort((a, b) => (b.ref?.monthSales ?? 0) - (a.ref?.monthSales ?? 0));
  else if (sort === 'active') keyed.sort((a, b) => (b.ref?.ownPosts ?? 0) - (a.ref?.ownPosts ?? 0) || +new Date(a.e.appliedAt ?? a.e.createdAt) - +new Date(b.e.appliedAt ?? b.e.createdAt));
  else if (sort === 'tier') keyed.sort((a, b) => tierIndex(tiers, b.ref?.tier?.key) - tierIndex(tiers, a.ref?.tier?.key));
  else keyed.sort((a, b) => +new Date(a.e.appliedAt ?? a.e.createdAt) - +new Date(b.e.appliedAt ?? b.e.createdAt));
  const rows = keyed.slice((page - 1) * limit, page * limit).map(({ e, ref }) => {
    const award = e.award ? awards.find((a) => String(a._id) === String(e.award)) : null;
    return {
      _id: e._id,
      partner: ref,
      status: e.status,
      source: e.source,
      decision: e.decision,
      reason: e.reason,
      pitch: e.pitch,
      appliedAt: e.appliedAt ?? e.createdAt,
      invite: e.invite ?? null,
      order: e.order ? briefs.get(String(e.order)) ?? null : null,
      needsAddress: e.needsAddress,
      receivedAt: e.receivedAt,
      sales: e.sales ?? null,
      award: award ? { ...(money ? { amount: award.amount } : {}), status: standing(award) } : null,
    };
  });
  sendResponse(res, { message: 'Entries', data: { rows, counts: counts.get(String(c._id)) }, pagination: { page, limit, total: all.length, pages: Math.ceil(all.length / limit) } });
});

/** @route GET /api/v1/partners/campaigns/:id/people — who finished, who is working, and who hasn't started. */
export const listPeople = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  const settings = await getPartnerSettings();
  const { rows, idle } = await campaignPeople(c.toObject(), { money: canSeePartnerMoney(req), settings });
  sendResponse(res, { message: 'People', data: { rows: withTierNames(rows, settings), idle: withTierNames(idle, settings) } });
});

/** @route GET /api/v1/partners/campaigns/:id/partners/:partner — one partner in one campaign, for the side panel. */
export const getCampaignPartner = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  const [refs, user] = await Promise.all([partnerRefs([req.params.partner]), User.findById(req.params.partner).select('avatar partner.since').lean()]);
  const ref = refs.get(req.params.partner);
  if (!ref || !user) throw new ApiError('Partner not found', 404);
  const money = canSeePartnerMoney(req);
  sendResponse(res, { message: 'Partner in the campaign', data: { money, partner: { ...ref, avatar: user.avatar || '', since: user.partner?.since ?? null }, ...(await campaignPartner(c, req.params.partner, { money })) } });
});

/** 409 PLACES_FULL when every place is held. Call it inside `choosing`. */
const assertPlace = async (campaignId, except = null) => {
  const [{ places }, taken] = await Promise.all([PartnerCampaign.findById(campaignId).select('places').lean(), placesHeld(campaignId, except)]);
  if (places && taken >= places) throw new ApiError('All places are taken', 409, { code: 'PLACES_FULL', details: { places } });
};

/** @route PUT /api/v1/partners/campaigns/:id/entries/:entryId { decision, reason? } */
export const decideEntry = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  const { decision = null, reason } = req.body;
  const entry = await choosing(c._id, async () => {
    const e = await CampaignEntry.findOne({ _id: req.params.entryId, campaign: c._id });
    if (!e) throw new ApiError('Entry not found', 404, { code: 'NOT_FOUND' });
    if (e.status !== 'applied') throw new ApiError('Only applications waiting for an answer can be decided', 409, { code: 'NOT_PENDING', details: { status: e.status } });
    if (decision === 'accepted') await assertPlace(c._id, e._id);
    e.decision = decision;
    e.reason = decision === 'declined' ? clamp(reason, 300) : '';
    return e.save();
  });
  const ref = (await partnerRefs([entry.partner])).get(String(entry.partner));
  sendResponse(res, { message: 'Saved', data: { _id: entry._id, partner: ref, status: entry.status, decision: entry.decision, reason: entry.reason, effective: effectiveStatus(entry) } });
});

/** @route POST /api/v1/partners/campaigns/:id/send-results { dryRun? } */
export const sendResults = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  if (!['open', 'closed'].includes(c.status) || c.kind === 'boost') throw badState(c, 'send results');
  if (!req.body?.dryRun && c.status === 'open') {
    c.status = 'closed';
    await c.save();
  }
  const summary = await sendCampaignResults(c.toObject(), { dryRun: Boolean(req.body?.dryRun), by: req.user._id });
  if (!req.body?.dryRun) log(req, 'update', c, `Sent the results of "${c.titleEn}"`);
  sendResponse(res, { message: req.body?.dryRun ? 'Preview' : 'Results sent', data: summary });
});

/** @route POST /api/v1/partners/campaigns/:id/invite { partners, message, reservedUntil } */
export const inviteToCampaign = asyncHandler(async (req, res) => {
  const c = await find(req.params.id);
  if (c.kind === 'boost' || !['open', 'closed', 'running'].includes(c.status)) throw badState(c, 'invite');
  const { partners, message = '', reservedUntil } = req.body;
  if (+new Date(reservedUntil) <= Date.now()) throw new ApiError('Choose a date in the future', 400, { code: 'BAD_DATE' });
  const settings = await getPartnerSettings();
  const users = await User.find({ _id: { $in: partners } }).select('name email partner').lean();
  const taken = await placesHeld(c._id);
  const invited = [];
  const skipped = [];
  const reinvitable = ['expired', 'invite_declined', 'withdrawn'];
  // A running campaign only holds what its partners need: each new invitation needs units.
  if (c.status === 'running' && c.reward?.bundle?.length) {
    await assertPrStock(c.reward.bundle.map((b) => ({ product: b.product, qty: b.qty * Math.min(partners.length, Math.max(0, (c.places || 0) - taken)) })));
  }
  for (const id of partners) {
    const u = users.find((x) => String(x._id) === String(id));
    if (!u || (!isPartner(u) && u.partner?.status !== 'suspended')) {
      skipped.push({ partner: id, reason: 'not_partner' });
      continue;
    }
    if (!isPartner(u)) {
      skipped.push({ partner: id, reason: 'stopped' });
      continue;
    }
    if (!mayApply(u, settings, { audience: null, tab: 'campaigns' })) {
      skipped.push({ partner: id, reason: 'no_tab' });
      continue;
    }
    const added = await choosing(c._id, async () => {
      const existing = await CampaignEntry.findOne({ campaign: c._id, partner: id });
      if (existing && !reinvitable.includes(existing.status)) return false;
      await assertPlace(c._id);
      const data = { source: 'invited', status: 'invited', decision: null, reason: '', invite: { message: clamp(message, 300), reservedUntil, by: req.user._id }, withdrawnAt: null };
      if (existing) Object.assign(existing, data, { order: null, needsAddress: false });
      await (existing ?? new CampaignEntry({ campaign: c._id, partner: id, ...data })).save();
      return true;
    });
    if (!added) {
      skipped.push({ partner: id, reason: 'already_in' });
      continue;
    }
    invited.push(id);
    await tell(id, 'campaignInvite', {
      params: { ...campaignParams(c), message: clamp(message, 300), reservedUntil },
      mail: (l) => ({ title: l === 'en' ? c.titleEn : c.titleAr, message: clamp(message, 300), reservedUntil: new Date(reservedUntil) }),
    });
  }
  log(req, 'update', c, `Invited ${invited.length} partners to "${c.titleEn}"`);
  sendResponse(res, { message: 'Invitations sent', data: { invited: invited.length, skipped } });
});

/** @route POST /api/v1/partners/campaigns/:id/entries/:entryId/complete — pays the cash reward of a content entry. */
export const completeEntry = asyncHandler(async (req, res) => {
  const money = canSeePartnerMoney(req);
  const c = await find(req.params.id);
  if (c.kind !== 'content') throw badState(c, 'complete an entry');
  const entry = await CampaignEntry.findOne({ _id: req.params.entryId, campaign: c._id });
  if (!entry) throw new ApiError('Entry not found', 404, { code: 'NOT_FOUND' });
  if (entry.status !== 'accepted') throw new ApiError('Only an accepted entry can be completed', 409, { code: 'NOT_ACCEPTED', details: { status: entry.status } });
  if ((c.reward?.cash ?? 0) > 0 && !canSetMoney(req)) throw new ApiError('You cannot pay money rewards', 403, { code: 'NO_PAYOUT_RIGHT' });
  const row = await payEntry(entry, c.toObject());
  // The delivery shows done too (kept done even without approved content).
  const task = await loadTask('campaign', entry._id).catch(() => null);
  if (task) await forceDone(task).catch(() => null);
  log(req, 'update', c, `Completed an entry of "${c.titleEn}"`);
  sendResponse(res, { message: 'Done', data: { _id: entry._id, status: entry.status, doneAt: entry.doneAt, award: row ? { ...(money ? { amount: row.amount } : {}), status: row.status } : null } });
});
