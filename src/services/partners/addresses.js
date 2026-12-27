// src/services/partners/addresses.js — partners we cannot reach by email, and the address the program writes to.
import PartnerApplication from '../../models/PartnerApplication.js';
import PartnerEmail from '../../models/PartnerEmail.js';
import User from '../../models/User.js';
import ApiError from '../../utils/apiError.js';
import { cleanEmail, domainTakesMail, emailProblem, isPlaceholderEmail, mailboxKey, suggestEmail } from '../../utils/emailAddress.js';
import { accountOfMailbox } from '../../utils/mailboxAccount.js';

/** The provider said no to the last email, and will again. */
const BOUNCED = ['NO_MAILBOX', 'BAD_DOMAIN', 'MAILBOX_FULL'];

/** Another account or partner that already uses this mailbox. */
export const mailboxOwner = async (email, exceptId) => {
  const account = await accountOfMailbox(email, exceptId);
  if (account) return account;
  return User.findOne({ _id: { $ne: exceptId }, 'partner.contactEmail': cleanEmail(email) }).select('_id name').lean();
};

/** Map(id → where each partner gets program emails); the same order as contactEmail in access.js. */
const contactsOf = async (users) => {
  const applications = await PartnerApplication.find({ user: { $in: users.map((u) => u._id) }, status: 'approved' }).sort({ createdAt: 1 }).select('user email').lean();
  const applied = new Map(applications.map((a) => [String(a.user), a.email]));
  return new Map(users.map((u) => [String(u._id), cleanEmail(u.partner?.contactEmail || applied.get(String(u._id)) || (isPlaceholderEmail(u.email) ? '' : u.email))]));
};

/** Map(id → { email, codes, suggestion, detail }) for the partners whose address has a problem. */
export const problemsOf = async (users) => {
  const contacts = await contactsOf(users);
  const last = await PartnerEmail.aggregate([
    { $match: { partner: { $in: users.map((u) => u._id) }, status: { $in: ['delivered', 'failed'] } } },
    { $sort: { createdAt: -1 } },
    { $group: { _id: '$partner', to: { $first: '$to' }, status: { $first: '$status' }, code: { $first: '$code' }, detail: { $first: '$detail' } } },
  ]);
  const lastOf = new Map(last.map((r) => [String(r._id), r]));
  const sharing = new Map();
  for (const [id, email] of contacts) if (email) sharing.set(mailboxKey(email), [...(sharing.get(mailboxKey(email)) ?? []), id]);
  const out = new Map();
  for (const [id, email] of contacts) {
    const codes = [];
    const shape = emailProblem(email);
    const sent = lastOf.get(id);
    if (shape) codes.push(shape);
    else if (sent?.status === 'failed' && sent.to === email && BOUNCED.includes(sent.code)) codes.push(sent.code);
    const shared = email ? sharing.get(mailboxKey(email)).filter((other) => other !== id) : [];
    if (shared.length) codes.push('DUPLICATE');
    if (codes.length) out.set(id, { email, codes, suggestion: suggestEmail(email), sharedWith: shared });
  }
  return out;
};

/** Set where a partner gets program emails. '' goes back to the account's own address. `allowShared`: the team says two partners share it. */
export const saveContactEmail = async (user, value, { allowShared = false } = {}) => {
  const email = cleanEmail(value);
  if (email) {
    const problem = emailProblem(email);
    if (problem === 'TYPO') throw new ApiError(`Did you mean ${suggestEmail(email)}?`, 400, { code: 'EMAIL_TYPO', details: { suggestion: suggestEmail(email) } });
    if (problem || !(await domainTakesMail(email))) throw new ApiError('This email address does not exist', 400, { code: 'EMAIL_BAD' });
    if (!allowShared && (await mailboxOwner(email, user._id))) throw new ApiError('Another account already uses this email', 409, { code: 'EMAIL_TAKEN' });
  }
  await User.updateOne({ _id: user._id }, { $set: { 'partner.contactEmail': email } }, { timestamps: false });
  return email;
};
