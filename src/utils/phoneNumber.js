// src/utils/phoneNumber.js

export function parsePhoneDigits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

/**
 * Build WhatsApp international digits (no +) from a national/local number and dial code.
 * Supports full international input (+… / 00…) without relying on a fixed country.
 */
export function normalizeWhatsAppPhoneDigits(phone, dialCode = '20') {
  const raw = String(phone ?? '').trim();
  let digits = parsePhoneDigits(phone);
  const dial = parsePhoneDigits(dialCode);

  if (!digits) return '';

  if (raw.startsWith('+') || raw.startsWith('00')) {
    if (raw.startsWith('00')) digits = digits.slice(2);
    if (digits.length >= 8 && digits.length <= 15) return digits;
  }

  if (dial && digits.startsWith(dial) && digits.length > dial.length + 5) {
    return digits;
  }

  if (digits.startsWith('0')) digits = digits.slice(1);

  if (!dial) return digits;
  return `${dial}${digits}`;
}

export function validateWhatsAppPhone(phone, dialCode = '20') {
  const trimmed = String(phone ?? '').trim();
  if (!trimmed) return { ok: true, normalized: '' };

  const dial = parsePhoneDigits(dialCode);
  if (dial && (dial.length < 1 || dial.length > 4)) {
    return { ok: false, message: 'WhatsApp country code must be 1–4 digits' };
  }

  if (!/^[+\d\s().-]+$/.test(trimmed)) {
    return { ok: false, message: 'WhatsApp must be a valid phone number' };
  }

  const normalized = normalizeWhatsAppPhoneDigits(trimmed, dial);
  if (!normalized || normalized.length < 8 || normalized.length > 15) {
    return {
      ok: false,
      message: 'WhatsApp number must be 8–15 digits in international format',
    };
  }

  return { ok: true, normalized };
}

/** Trim and collapse a contact phone for storage (keeps a leading +). */
export function sanitizeContactPhone(value) {
  return String(value ?? '')
    .trim()
    .replace(/[\s\-().]/g, '');
}

/**
 * 8–15 digits, optional leading + / 00 (covers Egyptian 01xxxxxxxxx and international).
 * An Egyptian mobile (01…) must be exactly 11 digits once normalised: a digit too many or
 * too few can't be called, so it is refused at entry instead of being stored.
 */
export function isValidContactPhone(value) {
  const phone = sanitizeContactPhone(value);
  if (!/^(\+|00)?\d{8,15}$/.test(phone)) return false;
  const normalized = normalizePhone(phone);
  if (/^01/.test(normalized) && normalized.length !== 11) return false;
  return true;
}

/**
 * One canonical form per number so the same phone typed differently is stored once.
 * Egyptian numbers → local 11 digits (01xxxxxxxxx) whether typed as +20…, 0020…, 20… or 1xxxxxxxxx;
 * landlines → 0 + area + number; anything else → digits with a leading + (international).
 * Returns '' when the value isn't a phone number (fewer than 8 digits).
 */
export function normalizePhone(value) {
  const raw = String(value ?? '').trim();
  let digits = parsePhoneDigits(raw);
  if (digits.length < 8) return '';

  const international = raw.startsWith('+') || raw.startsWith('00');
  if (raw.startsWith('00')) digits = digits.slice(2);

  // Egypt (+20): strip the country code back to the local 0-prefixed form.
  if (digits.startsWith('20') && (international || digits.length >= 11) && digits.length >= 10) {
    const local = digits.slice(2);
    return local.startsWith('0') ? local : `0${local}`;
  }
  // Country code typed with a leading 0 (020 1xxxxxxxxx).
  if (!international && /^0201[0125]\d{8}$/.test(digits)) return digits.slice(2);
  // 10-digit mobile without the leading 0 (1xxxxxxxxx).
  if (!international && /^1[0125]\d{8}$/.test(digits)) return `0${digits}`;
  if (international) return digits.length <= 15 ? `+${digits}` : '';
  return digits.length <= 15 ? digits : '';
}

/** Normalised, de-duplicated phones in first-seen order (empty/invalid values dropped). */
export function uniquePhones(values) {
  const seen = new Set();
  for (const value of values ?? []) {
    const phone = normalizePhone(value);
    if (phone) seen.add(phone);
  }
  return [...seen];
}
