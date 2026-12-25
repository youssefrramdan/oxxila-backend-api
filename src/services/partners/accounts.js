// src/services/partners/accounts.js
//
// The partner's own social accounts. Their work is counted by matching posts to these, so Instagram and
// Facebook must be there before they apply or send content (TikTok is optional). Sales and money never wait for them.
import logger from '../../config/logger.js';
import PartnerSocialLink from '../../models/PartnerSocialLink.js';
import User from '../../models/User.js';
import ApiError from '../../utils/apiError.js';
import { giveToOwner, igTagsOn } from './content/content.js';
import { readAccount } from './content/metaAccount.js';
import { rememberViews } from './content/metaInstagram.js';

export const REQUIRED_ACCOUNTS = ['instagram', 'facebook'];
export const ACCOUNTS = [...REQUIRED_ACCOUNTS, 'tiktok'];

const HOSTS = { instagram: /^(www\.|m\.)?(instagram\.com|instagr\.am)$/, facebook: /^(www\.|m\.|web\.|mbasic\.|[a-z]{2}-[a-z]{2}\.)?(facebook\.com|fb\.com|fb\.me)$/, tiktok: /^(www\.|m\.)?tiktok\.com$/ };
/** First words of a link that are pages of the site, not somebody's account. */
const NOT_NAMES = {
  instagram: ['p', 'reel', 'reels', 'tv', 'stories', 'explore', 'accounts', 'share', 's', 'direct'],
  facebook: ['reel', 'reels', 'watch', 'groups', 'events', 'marketplace', 'photo', 'photo.php', 'video.php', 'story.php', 'permalink.php', 'stories', 'hashtag', 'login', 'home.php', 'help', 'gaming', 'pages'],
  tiktok: ['t', 'v', 'discover', 'tag', 'music', 'foryou', 'login'],
};
const NAME = { instagram: /^[a-z0-9._]{1,30}$/, facebook: /^[a-z0-9.-]{3,70}$/, tiktok: /^[a-z0-9._]{2,24}$/ };

/**
 * What they wrote (a name, @name or a link) → how we keep it: the name for Instagram and TikTok, the path of the
 * profile for Facebook (`sara.ahmed`, `profile.php?id=100…`, `share/1Ab…`). Empty when it is not an account.
 */
export const normalizeAccount = (platform, raw) => {
  const text = String(raw ?? '').trim().replace(/[\u200e\u200f\u202a-\u202e]/g, '');
  if (!text || /\s/.test(text)) return '';
  let path = text;
  let query = new URLSearchParams();
  if (/^https?:\/\//i.test(text) || /^[\w.-]+\.[a-z]{2,}\//i.test(text)) {
    let url;
    try {
      url = new URL(/^https?:/i.test(text) ? text : `https://${text}`);
    } catch {
      return '';
    }
    if (!HOSTS[platform].test(url.hostname.toLowerCase())) return '';
    path = url.pathname;
    query = url.searchParams;
  } else if (text.includes('?')) {
    [path] = text.split('?');
    query = new URLSearchParams(text.slice(path.length));
  }
  const parts = path.split('/').filter(Boolean);
  const first = (parts[0] ?? '').replace(/^@+/, '').toLowerCase();
  if (platform === 'facebook') {
    if (first === 'profile.php') return /^\d{5,20}$/.test(query.get('id') ?? '') ? `profile.php?id=${query.get('id')}` : '';
    if (first === 'people' && /^\d{5,20}$/.test(parts[2] ?? '')) return `profile.php?id=${parts[2]}`;
    // The app's «share profile» link: its code is all it says. Links to a post have one more part (share/p/…).
    if (first === 'share') return parts.length === 2 && /^[A-Za-z0-9_-]{6,30}$/.test(parts[1]) ? `share/${parts[1]}` : '';
  }
  // «name/reels» is still the account; «name/posts/123» is a post.
  if (parts.length > 2 || (parts.length === 2 && !['reels', 'tagged', 'about', 'photos', 'videos'].includes(parts[1]))) return '';
  return NAME[platform].test(first) && !NOT_NAMES[platform].includes(first) ? first : '';
};

/** Which required accounts this partner has not given yet. */
export const missingAccounts = (user) => REQUIRED_ACCOUNTS.filter((p) => !normalizeAccount(p, user?.partner?.[p]));

const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Another partner who already has this account, or null. Old values were kept as they were written (a link, a slash at the end). */
const holderOf = async (platform, key, userId) => {
  const rx = new RegExp(`(^|[/@])${escapeRx(key)}/?${key.includes('?') ? '(&.*)?' : '([?#].*)?'}$`, 'i');
  const other = await User.findOne({ _id: { $ne: userId }, 'partner.isPartner': true, [`partner.${platform}`]: rx }).select('_id').lean();
  if (other) return other._id;
  if (platform !== 'instagram') return null;
  const link = await PartnerSocialLink.findOne({ platform, key, partner: { $ne: userId } }).lean();
  return link ? link.partner : null;
};

/** { instagram?, facebook?, tiktok? } as written → the fields to save. Throws 400 BAD_ACCOUNT / 409 ACCOUNT_TAKEN with the field. */
export const accountsToSave = async (userId, values) => {
  const set = {};
  for (const platform of ACCOUNTS) {
    if (values[platform] === undefined) continue;
    const raw = String(values[platform] ?? '').trim();
    if (!raw) {
      set[`partner.${platform}`] = '';
      continue;
    }
    const key = normalizeAccount(platform, raw);
    if (!key) throw new ApiError('This is not the name or the link of an account', 400, { code: 'BAD_ACCOUNT', details: { field: platform } });
    if (await holderOf(platform, key, userId)) throw new ApiError('This account belongs to another partner', 409, { code: 'ACCOUNT_TAKEN', details: { field: platform } });
    set[`partner.${platform}`] = key;
  }
  return set;
};

/** Route guard: applying and sending content need the accounts. */
export const requireAccounts = (req, res, next) => {
  const missing = missingAccounts(req.user);
  return next(missing.length ? new ApiError('Add your Instagram and Facebook accounts first', 403, { code: 'ACCOUNTS_REQUIRED', details: { missing } }) : undefined);
};

/** After a new Instagram name: the posts found from it are theirs, and does Meta give its views? Runs on its own, never throws. */
export const afterInstagram = async (userId, instagram, settings) => {
  try {
    await User.updateOne({ _id: userId }, { $set: { 'partner.metaViews': null } });
    if (instagram) await giveToOwner('instagram', instagram, userId);
    if (instagram && igTagsOn(settings)) await rememberViews(userId, await readAccount(instagram));
  } catch (error) {
    logger.error(`Could not check an Instagram account: ${error.message}`);
  }
};
