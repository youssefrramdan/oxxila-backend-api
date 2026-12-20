// src/services/partners/content/metaFacebook.js
//
// Facebook posts that mention the Oxxila page (fbMentions). Off by default: code and mock tests only.
// The author is a Facebook id; a team member links it to a partner once (PartnerSocialLink) or the
// referral code in the message gives a suggestion.
import PartnerContent from '../../../models/PartnerContent.js';
import User from '../../../models/User.js';
import { ingestFound } from './content.js';
import { parseLink } from './manual.js';
import { graph, pageId } from './metaClient.js';

/** Words of a message that could be a referral code (upper-cased, 3-20 letters/digits). */
export const codeCandidates = (message) => [...new Set(String(message || '').toUpperCase().match(/[A-Z0-9]{3,20}/g) ?? [])];

/** One /tagged item → data for `ingestFound` (pure). */
export const mapFbMention = (m) => {
  const parsed = parseLink(m.permalink_url || '');
  return {
    platform: 'facebook',
    source: 'meta_fb_mention',
    metaId: String(m.id),
    externalId: String(m.id),
    url: m.permalink_url || null,
    authorHandle: m.from?.id ? String(m.from.id) : null,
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

export const syncFbMentions = async ({ call = graph } = {}) => {
  const out = { found: 0, new: 0, updated: 0 };
  const res = await call(`${pageId()}/tagged`, { fields: 'id,message,created_time,permalink_url,from', limit: 50 });
  for (const m of res.data ?? []) {
    out.found += 1;
    if (await PartnerContent.exists({ platform: 'facebook', externalId: String(m.id) })) continue;
    const data = mapFbMention(m);
    data.suggestion = await suggestPartner(m.message);
    const r = await ingestFound(data);
    if (r.created) out.new += 1;
  }
  return out;
};
