// src/services/partners/mailLog.js
//
// What our mail server (Exim) says happened to an email after it took it. "Accepted by our server" is not "delivered":
// the provider can still delay or refuse it, and only the server's log says so.

const ID = String.raw`(?:[A-Za-z0-9]{6}-[A-Za-z0-9]{6,11}-[A-Za-z0-9]{2,4})`;
const LINE = new RegExp(String.raw`^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)? (?:[+-]\d{4} )?(?:\[\d+\] )?(${ID}) (<=|=>|\*\*|==) (.*)$`);

/** "250 OK id=1xhp4t-00000004lvm-2Twi" → the id. */
export const queueIdOf = (response) => new RegExp(String.raw`\bid=(${ID})\b`).exec(String(response ?? ''))?.[1] ?? null;

/** Why an email failed or waits, as a code the dashboard has words for. */
export const reasonOf = (text) => {
  const s = String(text ?? '');
  if (/over\s?quota|out of storage|mailbox (?:is )?full|[45]\.2\.2/i.test(s)) return 'MAILBOX_FULL';
  if (/5\.1\.1\b|NoSuchUser|does not exist|no mailbox|user unknown|unknown user|no such user|mailbox unavailable|5\.1\.10/i.test(s)) return 'NO_MAILBOX';
  if (/unrouteable address|host not found|no such domain|all relevant MX records point to non-existent/i.test(s)) return 'BAD_DOMAIN';
  if (/5\.7\.\d+|4\.7\.\d+|spam|blocked|blacklist|policy|unsolicited|rate limit/i.test(s)) return 'REFUSED';
  if (/timed out|timeout|connection refused|retry time not reached|could not connect|network|lost connection/i.test(s)) return 'CONNECTION';
  return 'OTHER';
};

/** The last thing the log says about each id: Map(id → { status, code, detail }). `byMessageId` finds an email whose hand-over was cut off. */
export const readLog = (text) => {
  const byId = new Map();
  const byMessageId = new Map();
  for (const line of String(text).split('\n')) {
    const m = LINE.exec(line);
    if (!m) continue;
    const [, id, mark, rest] = m;
    if (mark === '<=') {
      const messageId = /(?:^| )id=(\S+)/.exec(rest)?.[1];
      if (messageId) byMessageId.set(messageId, id);
    } else if (mark === '=>') byId.set(id, { status: 'delivered', code: null, detail: '' });
    else if (byId.get(id)?.status !== 'delivered') {
      byId.set(id, { status: mark === '**' ? 'failed' : 'sent', code: reasonOf(rest), detail: rest.replace(/^.*?: /, '').replace(/\\n/g, ' ').slice(0, 480) });
    }
  }
  return { byId, byMessageId };
};
