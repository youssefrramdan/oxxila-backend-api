// src/services/partners/content/metaStories.js
//
// Instagram story mentions through the Meta webhook (POST /api/v1/meta/webhook). Off by default
// (needs App Review): the switch settings.partnersHub.content.meta.stories must be on.
import crypto from 'crypto';
import PartnerContent from '../../../models/PartnerContent.js';
import logger from '../../../config/logger.js';
import { ingestFound } from './content.js';
import { graph } from './metaClient.js';
import { mergeStats } from './stats.js';

/** `X-Hub-Signature-256: sha256=<hex>` over the raw body with the app secret. */
export const verifySignature = (rawBody, header, secret) => {
  if (!secret || !header || !Buffer.isBuffer(rawBody) && typeof rawBody !== 'string') return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(String(header));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** GET handshake: the challenge to echo, or null when the token does not match. */
export const verifyHandshake = (query, token) => (query['hub.mode'] === 'subscribe' && token && query['hub.verify_token'] === token ? String(query['hub.challenge'] ?? '') : null);

/**
 * A webhook payload. `fields`: 'mentions' (a story mentioned us) and 'story_insights' (numbers of one).
 * `call` is the Graph function. Returns { stories, insights }.
 */
export const handleWebhook = async (payload, { settings, call = graph } = {}) => {
  const out = { stories: 0, insights: 0 };
  if (!settings?.partnersHub?.content?.meta?.enabled || !settings?.partnersHub?.content?.meta?.stories) return out;
  for (const entry of payload?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      try {
        if (change.field === 'mentions' && change.value?.media_id) {
          const m = await call(String(change.value.media_id), { fields: 'id,username,media_type,media_product_type,permalink,timestamp,media_url' });
          const r = await ingestFound({
            platform: 'instagram',
            source: 'meta_story',
            metaId: String(m.id),
            externalId: String(m.id),
            url: null,
            authorHandle: m.username ? `@${String(m.username).toLowerCase()}` : null,
            format: 'story',
            postedAt: m.timestamp ? new Date(m.timestamp) : new Date(),
            caption: '',
            stats: {},
            mediaUrl: m.media_url || null,
          });
          if (r.created) out.stories += 1;
        } else if (change.field === 'story_insights' && change.value?.media_id) {
          const c = await PartnerContent.findOne({ metaId: String(change.value.media_id) });
          if (!c) continue;
          const v = change.value;
          const merged = mergeStats(c.stats, c.statsSource, { views: v.impressions, reach: v.reach, replies: v.replies, shares: v.shares }, 'meta');
          c.stats = merged.stats;
          c.statsSource = merged.statsSource;
          c.statsAt = new Date();
          await c.save();
          out.insights += 1;
        }
      } catch (error) {
        logger.error(`Story webhook item failed: ${error.message}`);
      }
    }
  }
  return out;
};
