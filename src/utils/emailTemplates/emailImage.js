// src/utils/emailTemplates/emailImage.js

/**
 * Image URL that mail clients can show: absolute https, and for Cloudinary a small square JPEG
 * (originals can be multi-MB PNG/WebP, which webmail proxies often drop). '' when unusable.
 */
export function emailImageUrl(src, size = 112) {
  let url = String(src ?? '').trim();
  if (!url) return '';
  if (url.startsWith('//')) url = `https:${url}`;
  if (url.startsWith('/')) {
    const base = (process.env.EMAIL_ASSETS_URL || process.env.CLIENT_URL || '').replace(/\/$/, '');
    if (!base) return '';
    url = `${base}${url}`;
  }
  url = url.replace(/^http:\/\//i, 'https://');
  if (!/^https:\/\//i.test(url)) return '';

  const marker = '/image/upload/';
  const at = url.indexOf(marker);
  if (url.includes('res.cloudinary.com') && at !== -1) {
    const head = url.slice(0, at + marker.length);
    let rest = url.slice(at + marker.length);
    // Drop an existing transformation segment ("w_300,c_fill/…") and use ours.
    if (/^[a-z]{1,3}_[^/]+\//i.test(rest)) rest = rest.slice(rest.indexOf('/') + 1);
    return `${head}c_pad,b_white,w_${size},h_${size},f_jpg,q_auto/${rest}`;
  }
  return url;
}
