// src/services/partners/messages.js — team messages: placeholders, the button, and what a partner has unread.
import PartnerNotification from '../../models/PartnerNotification.js';

export const DEFAULT_BUTTON_LABEL = 'افتح';
export const BUTTON_PATH = /^\/partners\/app(?:[/?#][^\s]{0,160})?$/;
const ANY_PATH = /^\/(?!\/)[^\s]{0,200}$/;

const firstNameOf = (name) => String(name ?? '').trim().split(/\s+/)[0] || '';

/** Put the partner's first name and code in `{الاسم}`/`{name}` and `{الكود}`/`{code}`. */
export const fillPlaceholders = (text, { name = '', code = '' } = {}) =>
  String(text ?? '')
    .replace(/\{\s*(?:الاسم|name)\s*\}/gi, () => firstNameOf(name))
    .replace(/\{\s*(?:الكود|code)\s*\}/gi, () => String(code ?? ''));

/** A button must open a partner page. */
export const isButtonPath = (to) => typeof to === 'string' && BUTTON_PATH.test(to.trim()) && !to.includes('//');

/**
 * The stored button: `button` wins; the old `link` becomes a button with the default label.
 * Returns null for no button, or throws a plain Error for a bad one.
 */
export const normalizeButton = ({ button, link } = {}) => {
  if (button && (button.to || button.label)) {
    const label = String(button.label ?? '').trim();
    const to = String(button.to ?? '').trim();
    if (!isButtonPath(to)) throw new Error('The button must open a page inside /partners/app');
    if (label.length < 1 || label.length > 30) throw new Error('The button text must be 1 to 30 characters');
    return { label, to };
  }
  if (link) {
    const to = String(link).trim();
    if (!ANY_PATH.test(to)) throw new Error('The link must be a page on the site');
    return { label: DEFAULT_BUTTON_LABEL, to };
  }
  return null;
};

/** The words one partner gets. */
export const personalize = ({ title, body }, user) => {
  const who = { name: user?.name, code: user?.referralCode };
  return { title: fillPlaceholders(title, who), body: fillPlaceholders(body, who) };
};

/** What a stored message row looks like to the partner. */
export const messageRow = (r) => ({
  _id: r._id,
  title: r.params?.title ?? '',
  body: r.params?.body ?? '',
  button: r.params?.button ?? (r.params?.link ? { label: DEFAULT_BUTTON_LABEL, to: r.params.link } : null),
  important: Boolean(r.params?.important),
  createdAt: r.createdAt,
  readAt: r.readAt ?? null,
});

/** Unread message count and the newest unread important one, for the badge and the home banner. */
export const unreadMessagesOf = async (partnerId) => {
  const [unreadMessages, important] = await Promise.all([
    PartnerNotification.countDocuments({ partner: partnerId, type: 'message', readAt: null }),
    PartnerNotification.findOne({ partner: partnerId, type: 'message', readAt: null, 'params.important': true }).sort({ createdAt: -1 }).select('params.title').lean(),
  ]);
  return { unreadMessages, importantMessage: important ? { _id: important._id, title: important.params?.title ?? '' } : null };
};
