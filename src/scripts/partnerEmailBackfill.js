// src/scripts/partnerEmailBackfill.js
//
// Messages emailed before emails were tracked: write down what the mail server's log says about each, so the report
// shows them and the failed ones can be sent again. Sends nothing. Only says what it would do unless --write is passed.
//
//   node src/scripts/partnerEmailBackfill.js <batch> [<batch> …] [--write]
import fs from 'node:fs';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import databaseConnection from '../config/db.js';
import PartnerEmail from '../models/PartnerEmail.js';
import PartnerNotification from '../models/PartnerNotification.js';
import User from '../models/User.js';
import { contactEmail } from '../services/partners/access.js';
import { readLog } from '../services/partners/mailLog.js';
import { shownStatus } from '../services/partners/mailQueue.js';
import { emailProblem } from '../utils/emailAddress.js';
import { teamMessageEmail } from '../utils/emailTemplates/partnerTemplates.js';

dotenv.config();
const args = process.argv.slice(2);
const write = args.includes('--write');
const batches = args.filter((a) => !a.startsWith('--'));
const path = process.env.MAIL_LOG || '/var/log/exim4/mainlog';
const text = [`${path}.1`, path].map((f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '')).join('\n');
const { byId } = readLog(text);
const sender = String(process.env.EMAIL_USER || '').toLowerCase();

/** Ours only: when each email was handed over, and who it was for. */
const handed = new Map();
for (const line of text.split('\n')) {
  const m = /^(\S+ \S+) (\S+-\S+-\S+) (<=|=>|\*\*|==) (\S+)(?: <([^>]+)>)?/.exec(line);
  if (!m) continue;
  const [, at, id, mark, who, full] = m;
  if (mark === '<=') {
    if (who.toLowerCase() === sender) handed.set(id, { at: new Date(at.replace(' ', 'T')), to: '' });
  } else if (handed.has(id)) handed.get(id).to = (full || who).toLowerCase();
}

await databaseConnection();
for (const batch of batches) {
  const notes = await PartnerNotification.find({ type: 'message', batch }).lean();
  if (await PartnerEmail.exists({ batch })) {
    console.log(`${batch}: already written`);
    continue;
  }
  const rows = [];
  let unmatched = 0;
  const people = [];
  for (const note of notes) {
    const user = await User.findById(note.partner).select('name email partner.locale partner.contactEmail').lean();
    if (user) people.push({ note, user });
  }
  // Two accounts can share one mailbox: each email counts once, and the cleanly written address picks first.
  const marked = ({ user }) => /[^\x21-\x7e]/.test(user.email || '');
  people.sort((x, y) => marked(x) - marked(y));
  for (const { note, user } of people) {
    const to = await contactEmail(user);
    // The row was saved just before its email was handed over. The raw address may still have carried invisible marks.
    const id = [...handed].find(([, h]) => Math.abs(+h.at - +note.createdAt) < 90_000 && (h.to === to || (to && h.to.startsWith(`${to.split('@')[0]}@`))))?.[0];
    const base = { partner: user._id, type: 'message', batch, to, priority: 1, createdAt: note.createdAt, ...teamMessageEmail({ locale: user.partner?.locale || 'ar', name: user.name, ...note.params }) };
    const problem = emailProblem(to);
    if (id) {
      const { at } = handed.get(id);
      handed.delete(id);
      const seen = byId.get(id) ?? { status: 'sent', code: null, detail: '' };
      rows.push({ ...base, ...seen, queueId: id, attempts: 1, sentAt: at, ...(seen.status === 'sent' ? {} : { doneAt: new Date() }) });
    } else if (problem) rows.push({ ...base, status: 'failed', code: problem, doneAt: note.createdAt });
    else unmatched += 1;
  }
  const counts = {};
  for (const r of rows) counts[`${shownStatus(r.status)}${r.code ? ` ${r.code}` : ''}`] = (counts[`${shownStatus(r.status)}${r.code ? ` ${r.code}` : ''}`] ?? 0) + 1;
  console.log(batch, { notices: notes.length, emails: rows.length, unmatched, ...counts });
  if (write && rows.length) await PartnerEmail.insertMany(rows, { timestamps: true });
}
console.log(write ? 'Written.' : 'Nothing written. Add --write to save.');
await mongoose.disconnect();
