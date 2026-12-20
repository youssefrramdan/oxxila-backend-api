// src/services/partners/content/maintenance.js
//
// Phase 5 background work: the hourly step (`runContentMaintenance`, called from runPartnerMaintenance),
// the Meta sync (every 30 minutes) and the daily upload reminder. Each step is isolated.
import logger from '../../../config/logger.js';
import LoyaltySettings from '../../../models/LoyaltySettings.js';
import PartnerContent from '../../../models/PartnerContent.js';
import { HOUR } from '../shared.js';
import { retryStuck } from './ai.js';
import { autoConfirmAll, cfg, noticeTo, notifyTeam, taskLabel } from './content.js';
import { refreshAll } from './delivery.js';
import { tokenSet } from './metaClient.js';
import { syncFbMentions } from './metaFacebook.js';
import { refreshMetaStats, syncIgTags } from './metaInstagram.js';
import { daysLeftText } from './texts.js';


/** The hourly part of phase 5. Returns what it did (for logs and tests). */
export const runContentMaintenance = async ({ now = new Date() } = {}) => {
  const settings = await LoyaltySettings.getSingleton();
  const out = {};
  const step = async (name, fn) => {
    try {
      out[name] = await fn();
    } catch (error) {
      logger.error(`Content maintenance "${name}" failed: ${error.message}`);
    }
  };
  await step('deliveries', () =>
    refreshAll({
      now,
      settings,
      notify: async (kind, task) => {
        const label = await taskLabel(task.kind, task.parent, task.doc);
        const d = task.doc.delivery;
        if (kind === 'reminder') {
          const days = Math.max(1, Math.ceil((+new Date(d.deliverBy) - +now) / (24 * HOUR)));
          await noticeTo(task.doc.partner, 'deliveryReminder', { kind: task.kind, item: String(task.doc._id), label, daysLeft: days }, (l) => ({ title: label || daysLeftText(l), deliverBy: d.deliverBy, daysLeft: days }));
        } else {
          await noticeTo(task.doc.partner, 'deliveryLate', { kind: task.kind, item: String(task.doc._id), label });
        }
      },
    })
  );
  await step('autoConfirm', () => autoConfirmAll(settings, now));
  await step('storyVanish', async () => {
    const hours = cfg(settings).storyReminderHours ?? 3;
    const rows = await PartnerContent.find({ format: 'story', status: 'approved', 'file.state': 'task', vanishRemindedAt: null, expiresAt: { $gt: now, $lte: new Date(+now + hours * HOUR) } }).select('_id').lean();
    if (!rows.length) return 0;
    await PartnerContent.updateMany({ _id: { $in: rows.map((r) => r._id) } }, { $set: { vanishRemindedAt: now } });
    await notifyTeam(`${rows.length} ستوري هتختفي قريب`, [`فيه ${rows.length} ستوري معتمدة لسه ملفها ما اتحفظش، وهتختفي خلال ${hours} ساعات. نزّل الملف دلوقتي.`], { path: '/partners/content/uploads' });
    return rows.length;
  });
  await step('ai', () => retryStuck(settings));
  return out;
};

/** The Meta sync: igTags (+ stats refresh) and fbMentions, each only while its switch is on. `force` ignores the switches' absence of tokens only. */
export const runMetaSync = async ({ force = false } = {}) => {
  const settings = await LoyaltySettings.getSingleton();
  const meta = cfg(settings).meta ?? {};
  const out = { found: 0, new: 0, updated: 0, gone: 0 };
  if (!tokenSet() || !meta.enabled) return { skipped: true, ...out };
  if (meta.igTags || force) {
    const r = await syncIgTags();
    const s = await refreshMetaStats();
    out.found += r.found;
    out.new += r.new;
    out.updated += r.updated + s.updated;
    out.gone += s.gone;
  }
  if (meta.fbMentions) {
    const r = await syncFbMentions();
    out.found += r.found;
    out.new += r.new;
  }
  return out;
};

let lastReminderDay = '';
const cairoDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(d);
const cairoHour = (d) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hour12: false }).format(d)) % 24;

/** Daily at `uploadReminderHour` (Cairo): tell the team when files are waiting to be uploaded. */
export const runUploadReminder = async ({ now = new Date() } = {}) => {
  const settings = await LoyaltySettings.getSingleton();
  if (cairoHour(now) !== (cfg(settings).uploadReminderHour ?? 10) || lastReminderDay === cairoDay(now)) return 0;
  lastReminderDay = cairoDay(now);
  const waiting = await PartnerContent.countDocuments({ 'file.state': 'task' });
  if (!waiting) return 0;
  return notifyTeam(`${waiting} ملف محتاج ينزّل المكتبة`, [`فيه ${waiting} محتوى معتمد لسه ملفه ما اتحفظش في المكتبة.`], { path: '/partners/content/uploads' });
};
