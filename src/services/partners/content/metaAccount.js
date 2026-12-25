// src/services/partners/content/metaAccount.js
//
// What Meta says about one Instagram account and its posts, read through our own account
// (`business_discovery`). It answers for Creator and Business accounts only: a personal account comes back
// as "invalid user id". A post of somebody else can never be read by its own id, so posts are matched by
// their short code. No database here.
import { normalizeHandle, parseLink } from './manual.js';
import { MetaError, graph, igUserId } from './metaClient.js';
import { mergeStats } from './stats.js';

const FIELDS = 'id,permalink,timestamp,media_type,like_count,comments_count,view_count,media_url,thumbnail_url';
/** How many of an account's newest posts are looked at. */
export const ACCOUNT_POSTS = 50;

const count = (v) => (typeof v === 'number' && v >= 0 ? v : undefined);

/** One media object → { code, metaId, postedAt, stats, mediaUrl, thumbUrl } (pure). */
export const readPost = (m) => {
  const parsed = parseLink(m.permalink);
  const video = m.media_type === 'VIDEO';
  return {
    code: parsed.ok ? parsed.externalId : null,
    metaId: String(m.id),
    postedAt: m.timestamp ? new Date(m.timestamp) : null,
    stats: { views: count(m.view_count), likes: count(m.like_count), comments: count(m.comments_count) },
    mediaUrl: m.media_url || null,
    thumbUrl: m.thumbnail_url || (video ? null : m.media_url) || null,
  };
};

/**
 * The account's newest posts: { state: 'ok' | 'personal' | 'no_handle', posts: Map(code → post), complete, oldest }.
 * `complete`: the list holds every post of the account. Throws MetaError when Meta itself failed.
 */
export const readAccount = async (rawHandle, { call = graph } = {}) => {
  const handle = normalizeHandle(rawHandle);
  const empty = { posts: new Map(), complete: false, oldest: null };
  if (!handle) return { state: 'no_handle', ...empty };
  try {
    const res = await call(igUserId(), { fields: `business_discovery.username(${handle}){media.limit(${ACCOUNT_POSTS}){${FIELDS}}}` });
    const rows = res?.business_discovery?.media?.data ?? [];
    const posts = new Map();
    let oldest = null;
    for (const m of rows) {
      const post = readPost(m);
      if (post.code) posts.set(post.code, post);
      if (post.postedAt && (!oldest || post.postedAt < oldest)) oldest = post.postedAt;
    }
    return { state: 'ok', posts, complete: rows.length < ACCOUNT_POSTS && !res?.business_discovery?.media?.paging?.cursors?.after, oldest };
  } catch (error) {
    if (error instanceof MetaError && error.notFound) return { state: 'personal', ...empty };
    throw error;
  }
};

/**
 * Put what Meta said on a content (no save). Returns true when a number changed.
 * `metaLook`: why numbers may be missing — ok | personal | no_handle | not_found.
 */
export const applyAccount = (c, account, now = new Date()) => {
  c.metaCheckedAt = now;
  const post = account.posts.get(c.externalId);
  if (!post) {
    c.metaLook = account.state === 'ok' ? 'not_found' : account.state;
    return false;
  }
  c.metaLook = 'ok';
  c.metaId = c.metaId ?? post.metaId;
  c.postedAt = c.postedAt ?? post.postedAt;
  c.missingAt = null;
  if (post.mediaUrl) c.mediaUrl = post.mediaUrl;
  if (post.thumbUrl) c.thumbUrl = post.thumbUrl;
  const merged = mergeStats(c.stats, c.statsSource, post.stats, 'meta');
  if (!merged.changed.length) return false;
  c.stats = merged.stats;
  c.statsSource = merged.statsSource;
  c.statsAt = now;
  return true;
};

/** Could this post have been on the account's list if it still existed? */
export const shouldBeListed = (c, account) => account.state === 'ok' && Boolean(c.postedAt) && (account.complete || (account.oldest && +new Date(c.postedAt) > +account.oldest));
