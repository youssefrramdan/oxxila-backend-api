// src/services/partners/content/metaInstagram.js
//
// Instagram posts that tag @oxxila.pharma (igTags): find new ones and keep their numbers fresh. Likes and
// comments come from the list of tags; views come from the account itself (metaAccount.js). A post Meta stops
// showing is only flagged (`missingAt`): a person decides whether it is gone, because "not shown" also
// means a private account or a removed tag. Read-only Graph calls. Contract: phase5-api.md §3.
import logger from '../../../config/logger.js';
import LoyaltySettings from '../../../models/LoyaltySettings.js';
import PartnerContent from '../../../models/PartnerContent.js';
import User from '../../../models/User.js';
import { DAY, HOUR } from '../shared.js';
import { ingestFound } from './content.js';
import { normalizeHandle, parseLink } from './manual.js';
import { applyAccount, readAccount, shouldBeListed } from './metaAccount.js';
import { MetaError, TOKEN_CODES, graph, igUserId } from './metaClient.js';

const TAG_FIELDS = 'id,username,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,media_url,thumbnail_url';
/** Nothing older than this is pulled or followed. */
export const LOOK_BACK_DAYS = 30;
const MAX_PAGES = 15;
const ACCOUNTS_PER_RUN = 40;
const ACCOUNT_EVERY = 6 * HOUR;

/** Statuses whose numbers still matter. */
export const IN_PLAY = ['in_review', 'awaiting_partner', 'changes', 'approved'];

/** REELS → reel, STORY → story, anything else → post. */
export const igFormat = (m) => (m.media_product_type === 'REELS' ? 'reel' : m.media_product_type === 'STORY' ? 'story' : 'post');

/** One Graph media object → the data `ingestFound` takes (pure). */
export const mapIgMedia = (m) => {
  const parsed = parseLink(m.permalink);
  return {
    platform: 'instagram',
    source: 'meta_ig_tag',
    metaId: String(m.id),
    externalId: parsed.ok ? parsed.externalId : String(m.id),
    url: m.permalink,
    authorHandle: m.username ? `@${String(m.username).toLowerCase()}` : null,
    format: igFormat(m),
    postedAt: m.timestamp ? new Date(m.timestamp) : null,
    caption: m.caption || '',
    stats: { likes: m.like_count, comments: m.comments_count },
    mediaUrl: m.media_url || null,
    thumbUrl: m.thumbnail_url || (m.media_type === 'VIDEO' ? null : m.media_url) || null,
  };
};

const markSync = (at) => LoyaltySettings.updateOne({ singletonKey: 'main' }, { $set: { 'partnersHub.content.meta.health.lastSyncAt': at } });

/**
 * Read the tagged posts of the last 30 days (newest first): new ones are added, known ones get their likes and
 * comments. `call` is the Graph function (tests pass a fake), `ingest` saves one post.
 * Returns { found, new, updated, seen: Set(codes), complete, created: [ids] }.
 */
export const syncIgTags = async ({ call = graph, now = new Date(), ingest = ingestFound, mark = markSync } = {}) => {
  const out = { found: 0, new: 0, updated: 0, seen: new Set(), complete: false, created: [] };
  const since = +now - LOOK_BACK_DAYS * DAY;
  let after = null;
  for (let page = 0; page < MAX_PAGES && !out.complete; page += 1) {
    const res = await call(`${igUserId()}/tags`, { fields: TAG_FIELDS, limit: 50, ...(after ? { after } : {}) });
    for (const m of res.data ?? []) {
      const data = mapIgMedia(m);
      if (data.postedAt && +data.postedAt < since) {
        out.complete = true;
        break;
      }
      out.found += 1;
      out.seen.add(data.externalId);
      try {
        const r = await ingest(data);
        if (r.created) {
          out.new += 1;
          out.created.push(r.content._id);
        } else if (r.updated) out.updated += 1;
      } catch (error) {
        logger.error(`Could not save a tagged post: ${error.message}`);
      }
    }
    after = res.paging?.next ? res.paging?.cursors?.after ?? null : null;
    if (!after) out.complete = true;
  }
  await mark(now);
  return out;
};

const handleOf = (c, partners) => normalizeHandle(c.authorHandle) || normalizeHandle(partners.get(String(c.partner))?.partner?.instagram);

/**
 * Views (and likes) of the partners' Instagram posts still in play, read account by account. `tags` is what
 * syncIgTags saw. A post that should be there and is not gets `missingAt`; its status, and any money, never change here.
 */
export const refreshMetaStats = async ({ call = graph, now = new Date(), tags = { seen: new Set(), complete: false } } = {}) => {
  const out = { updated: 0, missing: 0 };
  const since = new Date(+now - LOOK_BACK_DAYS * DAY);
  const rows = await PartnerContent.find({ platform: 'instagram', format: { $ne: 'story' }, externalId: { $ne: null }, partner: { $ne: null }, status: { $in: IN_PLAY }, createdAt: { $gte: since } });
  const partners = new Map((await User.find({ _id: { $in: rows.map((c) => c.partner) } }).select('partner.instagram').lean()).map((u) => [String(u._id), u]));
  const groups = new Map();
  for (const c of rows) {
    const handle = handleOf(c, partners);
    if (handle) groups.set(handle, [...(groups.get(handle) ?? []), c]);
  }
  const due = [...groups]
    .map(([handle, list]) => ({ handle, list, last: Math.min(...list.map((c) => +(c.metaCheckedAt ?? 0))) }))
    .filter((g) => +now - g.last >= ACCOUNT_EVERY)
    .sort((a, b) => a.last - b.last)
    .slice(0, ACCOUNTS_PER_RUN);
  for (const { handle, list } of due) {
    try {
      const account = await readAccount(handle, { call });
      for (const c of list) {
        if (applyAccount(c, account, now)) out.updated += 1;
        else if (c.metaLook === 'not_found' && !tags.seen.has(c.externalId) && !c.missingAt && shouldBeListed(c, account)) {
          c.missingAt = now;
          out.missing += 1;
        }
        await c.save();
      }
      await rememberViews(list[0].partner, account);
    } catch (error) {
      logger.error(`Meta numbers of @${handle} failed: ${error.message}`);
      if (error instanceof MetaError && ['NETWORK', 'NO_TOKEN', ...TOKEN_CODES].includes(error.code)) break;
    }
  }
  if (tags.complete) {
    // Personal accounts: the list of tags is all we have.
    const lost = await PartnerContent.updateMany(
      { source: 'meta_ig_tag', status: { $in: [...IN_PLAY, 'owner_unknown'] }, postedAt: { $gt: new Date(+since + HOUR) }, externalId: { $nin: [...tags.seen] }, metaLook: { $ne: 'ok' }, missingAt: null },
      { $set: { missingAt: now } }
    );
    out.missing += lost.modifiedCount;
  }
  return out;
};

/** Remember whether Meta gives this partner's views, so the sending page knows if it must ask for a screenshot. */
export const rememberViews = (partnerId, account) =>
  User.updateOne({ _id: partnerId }, { $set: { 'partner.metaViews': account.state === 'ok' && [...account.posts.values()].some((p) => p.stats.views !== undefined) } });
