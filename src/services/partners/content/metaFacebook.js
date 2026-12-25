// src/services/partners/content/metaFacebook.js
//
// Facebook posts that mention the Oxxila page (fbMentions). Off by default. Meta lists them for the page's
// own token only, with no name. The post's id starts with a number of its author: once the team says whose it is,
// that account's posts go to them. The referral code in the message gives a suggestion.
import PartnerContent from '../../../models/PartnerContent.js';
import User from '../../../models/User.js';
import { ingestFound } from './content.js';
import { parseLink } from './manual.js';
import { DAY } from '../shared.js';
import { LOOK_BACK_DAYS } from './metaInstagram.js';
import { MetaError, graph, pageId } from './metaClient.js';

/** Words of a message that could be a referral code (upper-cased, 3-20 letters/digits). */
export const codeCandidates = (message) => [...new Set(String(message || '').toUpperCase().match(/[A-Z0-9]{3,20}/g) ?? [])];

/** The author's number: `from` when Meta gives it, else the first part of «author_post». It is not the number in a profile link. */
export const authorOf = (m) => {
  if (m.from?.id) return String(m.from.id);
  const [, author] = /^(\d+)_\d+$/.exec(String(m.id)) ?? [];
  return author && author !== pageId() ? author : null;
};

/** One /tagged item → data for `ingestFound` (pure). */
export const mapFbMention = (m) => {
  const parsed = parseLink(m.permalink_url || '');
  return {
    platform: 'facebook',
    source: 'meta_fb_mention',
    metaId: String(m.id),
    externalId: String(m.id),
    url: m.permalink_url || null,
    authorHandle: authorOf(m),
    format: parsed.ok && parsed.format && parsed.format !== 'story' ? parsed.format : 'post',
    postedAt: m.created_time ? new Date(m.created_time) : null,
    caption: m.message || '',
    stats: {},
    mediaUrl: null,
  };
};

/** The partner whose referral code is written in the message, or null. */
export const suggestPartner = async (message) => {
  const codes = codeCandidates(message);
  if (!codes.length) return null;
  const user = await User.findOne({ referralCode: { $in: codes }, 'partner.isPartner': true }).select('_id').lean();
  return user?._id ?? null;
};

/** The page's own token, asked for with ours. It is never stored. */
export const pageToken = async ({ call = graph } = {}) => {
  const res = await call(pageId(), { fields: 'access_token' });
  if (!res?.access_token) throw new MetaError('The page gives no token', { code: 'NO_PAGE_TOKEN' });
  return res.access_token;
};

export const syncFbMentions = async ({ call = graph, now = new Date() } = {}) => {
  const out = { found: 0, new: 0, updated: 0 };
  const token = await pageToken({ call });
  const res = await call(`${pageId()}/tagged`, { fields: 'id,message,created_time,permalink_url', limit: 50 }, { token });
  for (const m of res.data ?? []) {
    if (m.created_time && +new Date(m.created_time) < +now - LOOK_BACK_DAYS * DAY) continue;
    out.found += 1;
    const author = authorOf(m);
    // Kept before the author was read from the id.
    if (author) await PartnerContent.updateOne({ platform: 'facebook', externalId: String(m.id), authorHandle: null }, { $set: { authorHandle: author } });
    if (await PartnerContent.exists({ platform: 'facebook', externalId: String(m.id) })) continue;
    const data = mapFbMention(m);
    data.suggestion = await suggestPartner(m.message);
    const r = await ingestFound(data);
    if (r.created) out.new += 1;
  }
  return out;
};
