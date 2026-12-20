// src/services/partners/content/ai.js
//
// Reads the numbers off a stats screenshot with Gemini (REST, key GEMINI_API_KEY, model from the
// settings). Only numbers or null come back; the raw answer is never stored. Failures never block anything.
// The in-process queue runs at most 2 reads at once and retries a failed one once.
import MediaFile from '../../../models/MediaFile.js';
import PartnerContent from '../../../models/PartnerContent.js';
import logger from '../../../config/logger.js';
import { RELEVANT, mergeStats } from './stats.js';
import { readFileBytes } from './storage.js';

export const aiAvailable = () => Boolean(process.env.GEMINI_API_KEY);

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const toAscii = (s) => String(s).replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d))).replace(/٫/g, '.').replace(/٬/g, ',');

/** "1,234", "12.5K", "3.4M", "١٢٠٠", 55, "55" → a whole number; anything else → null. */
export const toCount = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  if (typeof value !== 'string') return null;
  const m = /^\s*([\d.,]+)\s*([kKmM]|ألف|الف|مليون)?\s*$/.exec(toAscii(value));
  if (!m) return null;
  const raw = m[2] ? m[1].replace(/,/g, '') : m[1].replace(/,/g, '');
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const unit = (m[2] || '').toLowerCase();
  const mult = unit === 'k' || unit === 'ألف' || unit === 'الف' ? 1e3 : unit === 'm' || unit === 'مليون' ? 1e6 : 1;
  return Math.round(n * mult);
};

/** The model's text → { stats, unclear } for a format. Tolerates code fences and extra words. */
export const parseAiResponse = (text, format = 'reel') => {
  const wanted = RELEVANT[format] ?? RELEVANT.reel;
  let body = String(text ?? '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) return { stats: {}, unclear: [...wanted], ok: false };
  let json;
  try {
    json = JSON.parse(body.slice(start, end + 1));
  } catch {
    return { stats: {}, unclear: [...wanted], ok: false };
  }
  const stats = {};
  const unclear = [];
  for (const key of wanted) {
    const n = toCount(json?.[key]);
    if (n === null) unclear.push(key);
    else stats[key] = n;
  }
  return { stats, unclear, ok: true };
};

export const buildPrompt = (format) =>
  `This is a screenshot of Instagram/Facebook/TikTok insights for a ${format}. ` +
  `Read ONLY the numbers that are visibly shown. Return JSON only, no words, with exactly these keys: ${(RELEVANT[format] ?? RELEVANT.reel).join(', ')}. ` +
  'Each value is a whole number, or null if the number is not shown or you are not sure. Do not guess or calculate. Numbers like 12.5K mean 12500.';

/** Call Gemini once. Returns the text of the answer. Throws on any failure. */
export const callGemini = async ({ bytes, mime, format, model, fetchImpl = fetch }) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY is not set');
  const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ parts: [{ text: buildPrompt(format) }, { inline_data: { mime_type: mime, data: Buffer.from(bytes).toString('base64') } }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0 },
    }),
    signal: AbortSignal.timeout(45000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${String(body?.error?.message || '').slice(0, 160)}`);
  return body?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') ?? '';
};

/** What to do with a read: the new stats fields for the content (pure). */
export const applyRead = (content, parsed) => {
  const merged = mergeStats(content.stats, content.statsSource, parsed.stats, 'ai');
  return { ...merged, unclear: parsed.unclear.filter((k) => merged.stats[k] == null) };
};

/** Read one content's screenshot now. Never throws; records ai.status. */
export const readContent = async (contentId, { settings, callImpl = callGemini } = {}) => {
  const content = await PartnerContent.findById(contentId);
  if (!content?.screenshot) return null;
  try {
    const media = await MediaFile.findById(content.screenshot);
    if (!media) throw new Error('screenshot file missing');
    const cfg = settings?.partnersHub?.content?.ai ?? {};
    const text = await callImpl({ bytes: await readFileBytes(media), mime: media.mime, format: content.format, model: cfg.model || 'gemini-2.5-flash-lite' });
    const parsed = parseAiResponse(text, content.format);
    if (!parsed.ok) throw new Error('The answer was not JSON');
    const next = applyRead(content, parsed);
    content.stats = next.stats;
    content.statsSource = next.statsSource;
    content.statsAt = new Date();
    content.ai = { status: 'done', readAt: new Date(), unclear: next.unclear, error: '', tries: (content.ai?.tries ?? 0) + 1, queuedAt: null };
    await content.save();
    return content;
  } catch (error) {
    logger.error(`AI read failed for content ${contentId}: ${error.message}`);
    content.ai = { ...(content.ai?.toObject?.() ?? {}), status: 'failed', error: String(error.message).slice(0, 200), tries: (content.ai?.tries ?? 0) + 1 };
    await content.save().catch(() => {});
    return null;
  }
};

// ── Queue ──

const MAX_PARALLEL = 2;
const waiting = [];
const running = new Set();
const known = new Set();

const pump = () => {
  while (running.size < MAX_PARALLEL && waiting.length) {
    const job = waiting.shift();
    running.add(job.id);
    (async () => {
      let result = null;
      try {
        const { getPartnerSettings } = await import('../program.js');
        result = await readContent(job.id, { settings: await getPartnerSettings(), callImpl: job.callImpl });
        if (!result && job.tries < 1) {
          job.tries += 1;
          waiting.push(job);
        }
      } catch (error) {
        logger.error(`AI queue error: ${error.message}`);
      } finally {
        running.delete(job.id);
        if (!waiting.includes(job)) known.delete(job.id);
        pump();
      }
    })();
  }
};

/** Queue a read when AI is available and switched on; otherwise mark ai.status 'off'. Returns the status. */
export const enqueueRead = async (contentId, settings, { callImpl } = {}) => {
  const on = aiAvailable() && Boolean(settings?.partnersHub?.content?.ai?.enabled);
  if (!on) {
    await PartnerContent.updateOne({ _id: contentId }, { $set: { 'ai.status': 'off' } });
    return 'off';
  }
  await PartnerContent.updateOne({ _id: contentId }, { $set: { 'ai.status': 'queued', 'ai.queuedAt': new Date() } });
  if (!known.has(String(contentId))) {
    known.add(String(contentId));
    waiting.push({ id: String(contentId), tries: 0, callImpl });
    pump();
  }
  return 'queued';
};

/** Hourly: queued reads the process forgot (restart), and failed ones that never got a second try. */
export const retryStuck = async (settings) => {
  if (!aiAvailable() || !settings?.partnersHub?.content?.ai?.enabled) return 0;
  const old = new Date(Date.now() - 10 * 60 * 1000);
  const rows = await PartnerContent.find({ screenshot: { $ne: null }, $or: [{ 'ai.status': 'queued', 'ai.queuedAt': { $lte: old } }, { 'ai.status': 'failed', 'ai.tries': { $lt: 2 } }] })
    .select('_id')
    .limit(50)
    .lean();
  for (const r of rows) await enqueueRead(r._id, settings);
  return rows.length;
};
