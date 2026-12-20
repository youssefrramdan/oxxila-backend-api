// src/services/partners/content/manual.js
//
// Links a partner pastes: parse, normalize, validate. Pure functions (no database).
// Contract: phase5-api.md §2 rule 7.

const IG_HOSTS = ['instagram.com', 'instagr.am'];
const FB_HOSTS = ['facebook.com', 'fb.com', 'fb.watch'];
const TT_HOSTS = ['tiktok.com'];
/** The few Facebook query keys that identify a post (everything else is stripped). */
const FB_KEEP = ['v', 'story_fbid', 'fbid', 'id'];

const bareHost = (host) => host.replace(/^(www|m|mobile|web|mbasic|l|business)\./, '');
const hostIs = (host, list) => list.some((h) => host === h || host.endsWith(`.${h}`));

/** Lowercase username from "@Sara.Skin", "instagram.com/sara.skin/?hl=ar" or "sara.skin". Empty when none. */
export const normalizeHandle = (raw) => {
  let v = String(raw ?? '').trim();
  if (!v) return '';
  v = v.replace(/^https?:\/\//i, '').replace(/^(www\.)?(instagram\.com|instagr\.am)\//i, '');
  v = v.split(/[/?#]/)[0].replace(/^@+/, '').trim().toLowerCase();
  return /^[a-z0-9._]{1,40}$/.test(v) ? v : '';
};

const bad = (reason) => ({ ok: false, reason });

/**
 * { ok:true, url, platform, format, externalId, handle } or { ok:false, reason }.
 * `format` is a guess from the link ('reel' | 'post' | 'story' | null); the caller may override it.
 */
export const parseLink = (raw) => {
  let text = String(raw ?? '').trim();
  if (!text || text.length > 500 || /\s/.test(text)) return bad('empty');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let u;
  try {
    u = new URL(text);
  } catch {
    return bad('malformed');
  }
  if (!['http:', 'https:'].includes(u.protocol)) return bad('protocol');
  const rawHost = u.hostname.toLowerCase();
  if (!rawHost.includes('.') || rawHost.endsWith('.')) return bad('host');
  const host = bareHost(rawHost);
  const segs = u.pathname.split('/').filter(Boolean);
  const done = (platform, canonicalHost, path, extra = {}) => ({
    ok: true,
    platform,
    url: `https://${canonicalHost}${path}`.replace(/\/+$/, ''),
    format: null,
    externalId: null,
    handle: null,
    ...extra,
  });

  if (hostIs(host, IG_HOSTS)) {
    // /p/CODE, /reel/CODE, /reels/CODE, /tv/CODE, /<user>/p/CODE, /stories/<user>/<id>
    let i = 0;
    if (segs.length >= 3 && !['p', 'reel', 'reels', 'tv', 'stories'].includes(segs[0]) && ['p', 'reel', 'reels', 'tv'].includes(segs[1])) i = 1;
    const kind = segs[i];
    if (['p', 'reel', 'reels', 'tv'].includes(kind) && segs[i + 1] && /^[A-Za-z0-9_-]{5,}$/.test(segs[i + 1])) {
      const code = segs[i + 1];
      const reel = kind !== 'p';
      return done('instagram', 'instagram.com', `/${reel ? 'reel' : 'p'}/${code}`, { format: reel ? 'reel' : 'post', externalId: code, handle: i === 1 ? segs[0].toLowerCase() : null });
    }
    if (kind === 'stories' && segs[i + 1] && segs[i + 2] && /^\d+$/.test(segs[i + 2])) {
      return done('instagram', 'instagram.com', `/stories/${segs[i + 1].toLowerCase()}/${segs[i + 2]}`, { format: 'story', externalId: segs[i + 2], handle: segs[i + 1].toLowerCase() });
    }
    return bad('instagram_path');
  }

  if (hostIs(host, FB_HOSTS)) {
    const canon = host === 'fb.watch' ? 'fb.watch' : 'facebook.com';
    const keep = new URLSearchParams();
    for (const k of FB_KEEP) if (u.searchParams.get(k)) keep.set(k, u.searchParams.get(k));
    const q = keep.toString() ? `?${keep.toString()}` : '';
    if (canon === 'fb.watch') return segs.length ? done('facebook', canon, `/${segs.join('/')}`, { format: 'reel' }) : bad('facebook_path');
    const first = segs[0]?.toLowerCase();
    const special = ['watch', 'permalink.php', 'photo.php', 'photo', 'story.php', 'reel', 'share', 'stories', 'videos', 'video.php'];
    if (!segs.length) return bad('facebook_path');
    if (!special.includes(first) && segs.length < 2) return bad('facebook_path'); // a profile or page, not a post
    if (['watch', 'permalink.php', 'photo.php', 'story.php', 'video.php'].includes(first) && !q) return bad('facebook_path');
    const reel = first === 'reel' || first === 'watch' || first === 'video.php' || segs.includes('videos') || (first === 'share' && segs[1] === 'r');
    const story = first === 'stories';
    const path = `/${segs.join('/')}`;
    return done('facebook', canon, `${path}${q}`, { format: story ? 'story' : reel ? 'reel' : 'post', externalId: keep.get('v') || keep.get('story_fbid') || keep.get('fbid') || null });
  }

  if (hostIs(host, TT_HOSTS)) {
    if (!segs.length) return bad('tiktok_path');
    const known = (segs[0]?.startsWith('@') && segs[1] === 'video' && segs[2]) || (['t', 'v'].includes(segs[0]) && segs[1]) || (host.startsWith('vm.') || host.startsWith('vt.') ? segs.length >= 1 : false) || host !== 'tiktok.com';
    if (!known) return bad('tiktok_path');
    const canonHost = rawHost.replace(/^www\./, '');
    return done('tiktok', canonHost, `/${segs.join('/')}`, { format: 'reel', externalId: segs[0]?.startsWith('@') && segs[1] === 'video' ? segs[2] : null });
  }

  // Any other site: kept as it is, platform 'other'.
  return done('other', rawHost.replace(/^www\./, ''), `/${segs.join('/')}`);
};

/** True when a link is a plain, usable post link. */
export const isValidLink = (raw) => parseLink(raw).ok;

/** Is this format allowed for this link? A link never contradicts a clear format (reel link as a story). */
export const resolveFormat = (parsed, wanted) => {
  const ok = ['reel', 'post'];
  if (wanted && ok.includes(wanted)) return parsed.format === 'story' ? 'story' : wanted;
  return parsed.format && ok.includes(parsed.format) ? parsed.format : 'post';
};
