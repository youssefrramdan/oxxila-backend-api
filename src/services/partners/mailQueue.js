// src/services/partners/mailQueue.js
//
// Every partner email goes through here. On 2026-12-27 a message to 137 partners was handed to the mail server in seven
// seconds. Hostinger lets a VPS send 5 emails a minute and cuts every connection after that, so half of it was late by
// an hour or more, while the dashboard said "sent". So:
//
//  - Emails are written down first, then sent one at a time with a pause between them. A restart loses nothing.
//  - "Sent" is only what our own server took. Its log then says whether the partner's provider took it or refused it.
//  - What one partner waits for goes before a message to everybody.
import fs from 'node:fs/promises';
import logger from '../../config/logger.js';
import { isSafeLocal } from '../../config/safeLocal.js';
import PartnerEmail from '../../models/PartnerEmail.js';
import sendEmail from '../../utils/email.js';
import { cleanEmail, emailProblem } from '../../utils/emailAddress.js';
import { queueIdOf, readLog, reasonOf } from './mailLog.js';

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
/** 3 a minute: under the host's limit of 5, with room for order emails and the team's own mail. */
const gapMs = () => Math.max(0, Number(process.env.PARTNER_EMAIL_GAP_MS ?? 20000));
/** About how long until everything waiting now has gone out. */
export const minutesLeft = async () => Math.ceil(((await PartnerEmail.countDocuments({ status: 'queued' })) * gapMs()) / MIN);
const logPath = () => process.env.MAIL_LOG || '/var/log/exim4/mainlog';
/** Wait after each try our own server did not take; then it counts as failed. */
const RETRY = [1, 5, 15, 60].map((m) => m * MIN);
/** A hand-over that never finished (the app restarted) is looked at again after this. */
const STUCK = 10 * MIN;
/** The mail server itself gives up after 4 days; after this there is no answer to wait for. */
const NO_ANSWER = 5 * DAY;
/** Emails to groups wait while this many fresh ones cannot reach their provider. */
const CONGESTED = 3;
/** Sending again to the same address cannot work. */
export const NEEDS_NEW_ADDRESS = ['NO_EMAIL', 'BAD_ADDRESS', 'TYPO', 'NO_MAILBOX', 'BAD_DOMAIN'];

const BULK = new Set(['message', 'campaignNew', 'batchOpen', 'termsUpdated', 'idle', 'accessResent']);
/** Safe local may be connected to the live database: it only sends what it queued itself. */
const own = new Set();

/** Where partners' answers go: the shop's published address, never a personal one. */
const replyTo = () => process.env.PARTNER_REPLY_TO || 'info@oxxilapharma.com';

/** Write an email down and start sending. Resolves to whether it can go out; one without a usable address is kept as failed. */
export const queueEmail = async ({ partner = null, type, batch = null, to, subject, html, text = '' }) => {
  const address = cleanEmail(to);
  const problem = emailProblem(address);
  const row = await PartnerEmail.create({
    partner, type, batch, to: problem === 'NO_EMAIL' ? '' : address, subject, html, text,
    priority: BULK.has(type) ? 1 : 0,
    ...(problem ? { status: 'failed', code: problem, doneAt: new Date() } : {}),
  });
  if (problem) return false;
  own.add(String(row._id));
  kick();
  return true;
};

// ── Sending ──

const scope = () => (isSafeLocal() ? { _id: { $in: [...own] } } : {});

const congested = async (now) =>
  (await PartnerEmail.countDocuments({ status: 'sent', code: 'CONNECTION', sentAt: { $gt: new Date(+now - 30 * MIN) } })) >= CONGESTED;

const claim = async (now = new Date()) =>
  PartnerEmail.findOneAndUpdate(
    { ...scope(), status: 'queued', nextAt: { $lte: now }, ...((await congested(now)) ? { priority: 0 } : {}) },
    { $set: { status: 'sending', claimedAt: now }, $inc: { attempts: 1 } },
    { sort: { priority: 1, nextAt: 1, _id: 1 }, returnDocument: 'after' }
  ).lean();

/** What to do after our own server did not take it: try later, or give up. */
export const afterError = (error, attempts, now = new Date()) => {
  const detail = String(error?.response || error?.message || '').slice(0, 480);
  const final = error?.responseCode >= 500 && error?.code !== 'EAUTH';
  const wait = RETRY[attempts - 1];
  if (final || !wait) return { status: 'failed', code: final ? reasonOf(detail) : 'SERVER', detail, doneAt: now };
  return { status: 'queued', code: 'SERVER', detail, nextAt: new Date(+now + wait) };
};

const messageIdOf = (row) => `partner-${row._id}-${row.resends}@${(process.env.EMAIL_USER || '').split('@')[1] || 'oxxilapharma.com'}`;

const sendOne = async (row) => {
  const messageId = messageIdOf(row);
  await PartnerEmail.updateOne({ _id: row._id }, { $set: { messageId } });
  let set;
  try {
    const info = await sendEmail({ email: row.to, subject: row.subject, html: row.html, text: row.text, replyTo: replyTo(), messageId: `<${messageId}>` });
    set = { status: 'sent', code: null, detail: '', sentAt: new Date(), queueId: queueIdOf(info?.response) };
  } catch (error) {
    set = afterError(error, row.attempts);
  }
  await PartnerEmail.updateOne({ _id: row._id, status: 'sending' }, { $set: set });
};

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
let running = false;

/** Send what is due, one at a time. Never throws; one run at a time in this process. */
export const drain = async () => {
  if (running) return;
  running = true;
  try {
    for (let row = await claim(); row; row = await claim()) {
      await sendOne(row);
      await pause(gapMs());
    }
  } catch (error) {
    logger.error(`Partner email queue stopped: ${error.message}`);
  } finally {
    running = false;
  }
};

/** Start sending without waiting for it. */
export const kick = () => void drain();

// ── What happened after that ──

/** Our server's log, with yesterday's file when it is still needed. null when this machine has none. */
const loadLog = async (since) => {
  try {
    const today = await fs.readFile(logPath(), 'utf8');
    const first = Date.parse(today.slice(0, 19).replace(' ', 'T'));
    const older = !first || +since < first ? await fs.readFile(`${logPath()}.1`, 'utf8').catch(() => '') : '';
    return readLog(`${older}\n${today}`);
  } catch (error) {
    if (error.code !== 'ENOENT') logger.error(`Mail log not readable: ${error.message}`);
    return null;
  }
};

/** Move sent emails to delivered or failed from the mail server's log, and pick up hand-overs a restart cut off. */
export const trackDeliveries = async (now = new Date(), load = loadLog) => {
  if (isSafeLocal()) return;
  const [waiting, stuck] = await Promise.all([
    PartnerEmail.find({ status: 'sent' }).select('queueId sentAt code detail').lean(),
    PartnerEmail.find({ status: 'sending', claimedAt: { $lt: new Date(+now - STUCK) } }).select('messageId claimedAt').lean(),
  ]);
  if (!waiting.length && !stuck.length) return;
  const oldest = new Date(Math.min(...waiting.map((r) => +r.sentAt), ...stuck.map((r) => +r.claimedAt)));
  const log = await load(oldest);
  for (const row of stuck) {
    const queueId = log?.byMessageId.get(row.messageId);
    // Not in the log: it never left, so it goes back in line. Without a log nobody knows, and a person decides.
    const set = queueId ? { status: 'sent', queueId, sentAt: row.claimedAt } : log ? { status: 'queued', nextAt: now } : { status: 'failed', code: 'INTERRUPTED', doneAt: now };
    await PartnerEmail.updateOne({ _id: row._id, status: 'sending' }, { $set: set });
  }
  for (const row of waiting) {
    const seen = row.queueId ? log?.byId.get(row.queueId) : null;
    if (seen && (seen.status !== 'sent' || seen.code !== row.code)) {
      await PartnerEmail.updateOne({ _id: row._id, status: 'sent' }, { $set: { ...seen, ...(seen.status === 'sent' ? {} : { doneAt: now }) } });
    } else if (+now - +row.sentAt > NO_ANSWER) {
      await PartnerEmail.updateOne({ _id: row._id, status: 'sent' }, { $set: { status: 'failed', code: 'NO_ANSWER', doneAt: now } });
    }
  }
};

// ── Sending again ──

/**
 * Put failed emails back in line, and only those: each is taken by its `failed` state, so pressing twice sends once and
 * nobody who got it gets it again. `addressOf(partnerId)` gives the partner's address now.
 */
export const requeueFailed = async (filter, addressOf) => {
  const rows = await PartnerEmail.find({ ...filter, status: 'failed' }).select('partner to code').lean();
  let requeued = 0;
  let needAddress = 0;
  for (const row of rows) {
    const to = row.partner ? cleanEmail(await addressOf(row.partner)) : row.to;
    if (emailProblem(to) || (to === row.to && NEEDS_NEW_ADDRESS.includes(row.code))) {
      needAddress += 1;
      continue;
    }
    const taken = await PartnerEmail.updateOne(
      { _id: row._id, status: 'failed' },
      { $set: { status: 'queued', to, code: null, detail: '', attempts: 0, nextAt: new Date(), doneAt: null, sentAt: null, queueId: null }, $inc: { resends: 1 } }
    );
    if (!taken.modifiedCount) continue;
    own.add(String(row._id));
    requeued += 1;
  }
  if (requeued) kick();
  return { requeued, needAddress };
};

// ── Reading ──

/** What the team sees: delivered, failed, or still on its way. */
export const shownStatus = (status) => (['delivered', 'failed'].includes(status) ? status : 'pending');

/** Map(batch → { delivered, failed, pending }). */
export const batchCounts = async (batches) => {
  const rows = await PartnerEmail.aggregate([{ $match: { batch: { $in: batches } } }, { $group: { _id: { batch: '$batch', status: '$status' }, n: { $sum: 1 } } }]);
  const out = new Map();
  for (const { _id, n } of rows) {
    const counts = out.get(_id.batch) ?? { delivered: 0, failed: 0, pending: 0 };
    counts[shownStatus(_id.status)] += n;
    out.set(_id.batch, counts);
  }
  return out;
};
