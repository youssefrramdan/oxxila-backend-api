/** Where a partner shares their link. Same ids as the frontend's lib/invite.ts; anything else counts as direct. */
export const SHARE_SOURCES = ['wa', 'ig', 'fb', 'tt', 'tg', 'qr'];
export const DIRECT = 'direct';

export const cleanSource = (via) => (SHARE_SOURCES.includes(via) ? via : null);

/** The source of an order: only when the link that brought the buyer had the same code the order used. */
export const orderSource = (ref, couponCode) =>
  couponCode && String(ref?.code ?? '').trim().toUpperCase() === String(couponCode).toUpperCase() ? cleanSource(ref?.via) : null;
