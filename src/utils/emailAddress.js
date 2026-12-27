// src/utils/emailAddress.js — is an address one that can receive mail? Used at sign-up and before every partner email.
import dns from 'node:dns/promises';

/** Addresses copied on a phone often carry invisible direction marks or Arabic diacritics. */
export const cleanEmail = (value) =>
  String(value ?? '')
    .normalize('NFKC')
    .replace(/[\p{Cf}\p{Mn}\s]/gu, '')
    .toLowerCase();

const SHAPE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

/** Misspelled providers. Some of these domains exist and swallow or refuse the mail. */
const TYPOS = {
  'gmail.com': ['gamil.com', 'gmial.com', 'gmai.com', 'gmil.com', 'gmal.com', 'gmali.com', 'gmaill.com', 'gnail.com', 'gmail.co', 'gmail.con', 'gmail.cm', 'gmail.om', 'gmail.cpm', 'gmail.comm', 'gmail.net', 'gimail.com', 'gemail.com', 'gmsil.com'],
  'yahoo.com': ['yaho.com', 'yahooo.com', 'yhoo.com', 'yahoo.con', 'yahoo.co', 'yahho.com'],
  'hotmail.com': ['hotmial.com', 'hotmai.com', 'hotmil.com', 'hotmail.con', 'hotmail.co', 'hotamil.com'],
  'outlook.com': ['outlok.com', 'outlook.con', 'outloo.com', 'outlook.co'],
  'icloud.com': ['icloud.con', 'iclod.com', 'icoud.com', 'icloud.co'],
};
const FIX = new Map(Object.entries(TYPOS).flatMap(([right, wrong]) => wrong.map((d) => [d, right])));

/** The address they most likely meant, or null. */
export const suggestEmail = (value) => {
  const [local, domain] = cleanEmail(value).split('@');
  return local && FIX.has(domain) ? `${local}@${FIX.get(domain)}` : null;
};

/** Accounts made by Facebook without an address get a made-up one. */
export const isPlaceholderEmail = (email) => /@oauth\./i.test(String(email || ''));

/** null when the address looks right, else NO_EMAIL, BAD_ADDRESS or TYPO. */
export const emailProblem = (value) => {
  const email = cleanEmail(value);
  if (!email || isPlaceholderEmail(email)) return 'NO_EMAIL';
  if (!SHAPE.test(email) || email.includes('..') || email.startsWith('.') || email.includes('.@')) return 'BAD_ADDRESS';
  return suggestEmail(email) ? 'TYPO' : null;
};

/** The same mailbox written in two ways gives the same key (Gmail ignores dots and what follows a +). */
export const mailboxKey = (value) => {
  const [local = '', domain = ''] = cleanEmail(value).split('@');
  if (!/^(gmail|googlemail)\.com$/.test(domain)) return `${local}@${domain}`;
  return `${local.split('+')[0].replace(/\./g, '')}@gmail.com`;
};

/** False only when DNS clearly says the domain takes no mail. A slow or broken DNS never blocks anyone. */
export const domainTakesMail = async (value, resolver = dns) => {
  const domain = cleanEmail(value).split('@')[1];
  if (!domain) return false;
  const missing = (error) => ['ENOTFOUND', 'ENODATA'].includes(error?.code);
  const lookup = async () => {
    try {
      const mx = await resolver.resolveMx(domain);
      if (mx.length) return mx.some((r) => r.exchange && r.exchange !== '.');
    } catch (error) {
      if (!missing(error)) return true;
    }
    // Without MX records mail goes to the domain's own address.
    return resolver.resolve4(domain).then((ips) => ips.length > 0, (error) => !missing(error));
  };
  let timer;
  const late = new Promise((done) => { timer = setTimeout(done, 3000, true); });
  return Promise.race([lookup(), late]).finally(() => clearTimeout(timer));
};
