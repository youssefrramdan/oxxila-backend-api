// src/services/partners/content/metaInstagram.js
//
// Instagram posts that tag @oxxila.pharma (igTags): find new ones, keep their numbers fresh, notice
// when one disappears. Read-only Graph calls. Contract: phase5-api.md §3.
import LoyaltySettings from '../../../models/LoyaltySettings.js';
import PartnerContent from '../../../models/PartnerContent.js';
import logger from '../../../config/logger.js';
import { ingestFound, markGone } from './content.js';
import { parseLink } from './manual.js';
import { MetaError, graph, igUserId } from './metaClient.js';
import { mergeStats } from './stats.js';

const TAG_FIELDS = 'id,username,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,media_url,thumbnail_url';
const MAX_PAGES = 4;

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
  };
};

const markSync = (at = new Date()) => LoyaltySettings.updateOne({ singletonKey: 'main' }, { $set: { 'partnersHub.content.meta.health.lastSyncAt': at } });

/** Pull new tagged posts. `call` is the Graph function (tests pass a fake). Returns { found, new, updated }. */
export const syncIgTags = async ({ call = graph } = {}) => {
  const out = { found: 0, new: 0, updated: 0 };
  let after = null;
  let stop = false;
  for (let page = 0; page < MAX_PAGES && !stop; page += 1) {
    const res = await call(`${igUserId()}/tags`, { fields: TAG_FIELDS, limit: 50, ...(after ? { after } : {}) });
    for (const m of res.data ?? []) {
      out.found += 1;
      const data = mapIgMedia(m);
      const known = await PartnerContent.findOne({ platform: 'instagram', externalId: data.externalId }).select('source').lean();
      if (known && String(known.source).startsWith('meta_')) {
        stop = true; // newest first: everything after this one was seen before
        break;
      }
      const r = await ingestFound(data);
      if (r.created) out.new += 1;
      else if (r.updated) out.updated += 1;
    }
    after = res.paging?.cursors?.after && res.paging?.next ? res.paging.cursors.after : null;
    if (!after) break;
  }
  await markSync();
  return out;
};

/** Re-read like/comment counts of Meta content still in play (younger than 30 days); a deleted post → gone. */
export const refreshMetaStats = async ({ call = graph, now = new Date() } = {}) => {
  const since = new Date(+now - 30 * 24 * 3600 * 1000);
  const rows = await PartnerContent.find({ metaId: { $ne: null }, source: 'meta_ig_tag', status: { $in: ['in_review', 'awaiting_partner', 'approved'] }, createdAt: { $gte: since } }).limit(100);
  let updated = 0;
  let gone = 0;
  for (const c of rows) {
    try {
      const m = await call(c.metaId, { fields: 'like_count,comments_count' });
      const merged = mergeStats(c.stats, c.statsSource, { likes: m.like_count, comments: m.comments_count }, 'meta');
      if (merged.changed.length) {
        c.stats = merged.stats;
        c.statsSource = merged.statsSource;
        c.statsAt = now;
        await c.save();
        updated += 1;
      }
    } catch (error) {
      if (error instanceof MetaError && error.notFound) {
        await markGone(c);
        gone += 1;
      } else {
        logger.error(`Meta stats refresh failed for ${c._id}: ${error.message}`);
        if (error instanceof MetaError && ['NETWORK', 190, 10, 200].includes(error.code)) break;
      }
    }
  }
  return { updated, gone };
};
