// src/services/partners/content/ai.js
//
// Reads the numbers off the partner's screenshots with Gemini (REST, key GEMINI_API_KEY, model from the
// settings), only when somebody on the team asks. What it reads is a suggestion (`ai.proposed`): it counts
// after a person takes it. A failure always says why (`ai.reason`), and nothing waits for it.
import logger from '../../../config/logger.js';
import MediaFile from '../../../models/MediaFile.js';
import PartnerContent from '../../../models/PartnerContent.js';
import { RELEVANT, mergeStats } from './stats.js';
import { readFileBytes } from './storage.js';

export const aiAvailable = () => Boolean(process.env.GEMINI_API_KEY);

export const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
/** Google closed these to new projects: a setting saved with one uses the default. */
const RETIRED = ['gemini-2.5-flash-lite'];
export const modelOf = (ai) => (!ai?.model || RETIRED.includes(ai.model) ? DEFAULT_MODEL : ai.model);

/** Every way a read can fail. The page has a sentence for each. */
export const AI_REASONS = ['unclear', 'not_stats', 'bad_key', 'daily_limit', 'bad_model', 'network', 'busy', 'no_file', 'bad_answer'];

export class AiError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = 'AiError';
    this.reason = reason;
  }
}

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const toAscii = (s) => String(s).replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d))).replace(/٫/g, '.').replace(/٬/g, ',');

/** "1,234", "12.5K", "3.4M", "١٢٠٠", 55, "55" → a whole number; anything else → null. */
export const toCount = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  if (typeof value !== 'string') return null;
  const m = /^\s*([\d.,]+)\s*([kKmM]|ألف|الف|مليون)?\s*$/.exec(toAscii(value));
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const unit = (m[2] || '').toLowerCase();
  const mult = unit === 'k' || unit === 'ألف' || unit === 'الف' ? 1e3 : unit === 'm' || unit === 'مليون' ? 1e6 : 1;
  return Math.round(n * mult);
};

/** The model's text → { stats, unclear, isStats } for a format. Tolerates code fences and extra words. */
export const parseAiResponse = (text, format = 'reel') => {
  const wanted = RELEVANT[format] ?? RELEVANT.reel;
  const bad = { stats: {}, unclear: [...wanted], isStats: false, ok: false };
  const body = String(text ?? '').trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) return bad;
  let json;
  try {
    json = JSON.parse(body.slice(start, end + 1));
  } catch {
    return bad;
  }
  const stats = {};
  const unclear = [];
  for (const key of wanted) {
    const n = toCount(json?.[key]);
    if (n === null) unclear.push(key);
    else stats[key] = n;
  }
  return { stats, unclear, isStats: json?.isStats !== false, ok: true };
};

export const buildPrompt = (format, pictures = 1) => {
  const keys = RELEVANT[format] ?? RELEVANT.reel;
  return [
    `${pictures > 1 ? `These ${pictures} pictures are screens` : 'This picture is a screen'} of the insights of one ${format} on Instagram, Facebook or TikTok, in Arabic or English.`,
    'Read ONLY the numbers that are visibly shown. Do not guess, add up or calculate.',
    `Return JSON only, with exactly these keys: isStats, ${keys.join(', ')}.`,
    'isStats is false when no picture shows the numbers of a post.',
    'Every other key is a whole number, or null if it is not shown or you are not sure. 12.5K, 12.5 ألف and ١٢٫٥ ألف all mean 12500.',
    'views = Views / Plays / المشاهدات / مرات التشغيل. reach = Accounts reached / Viewers / الوصول / الحسابات التي تم الوصول إليها. likes = الإعجابات. comments = التعليقات. shares = المشاركات / مرات المشاركة. saves = مرات الحفظ. replies = الردود. linkClicks = نقرات الرابط.',
    'Icons say what a number is, with no words near it: a heart is likes, a speech bubble is comments, a paper plane is shares, a bookmark is saves, two circling arrows are reposts (not shares).',
  ].join(' ');
};

/** Google's answer to a failed call → our reason (pure). */
export const failureReason = (status, message = '') => {
  if (status === 429) return 'daily_limit';
  if (status === 404) return 'bad_model';
  if (status === 401 || status === 403 || /api[ _]key/i.test(message)) return 'bad_key';
  if (status >= 500) return 'busy';
  return 'bad_answer';
};

/** One call to Gemini with every picture. Returns the text of the answer. Throws AiError. */
export const callGemini = async ({ images, format, model, fetchImpl = fetch }) => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new AiError('bad_key', 'GEMINI_API_KEY is not set');
  let res;
  let body;
  try {
    res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: buildPrompt(format, images.length) }, ...images.map((i) => ({ inline_data: { mime_type: i.mime, data: Buffer.from(i.bytes).toString('base64') } }))] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0 },
      }),
      signal: AbortSignal.timeout(45000),
    });
    body = await res.json().catch(() => ({}));
  } catch (error) {
    throw new AiError('network', `Network: ${error.message}`);
  }
  if (!res.ok) {
    const message = String(body?.error?.message || '').slice(0, 160);
    throw new AiError(failureReason(res.status, message), `Gemini ${res.status}: ${message}`);
  }
  return body?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') ?? '';
};

/** Every screenshot of the numbers, old way and new way. */
export const statShotsOf = (c) => [...new Set([...(c.statShots ?? []), c.screenshot].filter(Boolean).map(String))];

/** Read the content's screenshots now. Never throws and never touches the numbers: it fills `ai`. */
export const readContent = async (content, { settings, callImpl = callGemini, load = (ids) => MediaFile.find({ _id: { $in: ids } }), bytes = readFileBytes } = {}) => {
  const tries = (content.ai?.tries ?? 0) + 1;
  const base = { readAt: new Date(), tries, queuedAt: null };
  try {
    const files = await load(statShotsOf(content));
    if (!files.length) throw new AiError('no_file', 'No screenshot');
    const images = await Promise.all(files.map(async (m) => ({ mime: m.mime, bytes: await bytes(m) }))).catch((error) => {
      throw new AiError('no_file', error.message);
    });
    const text = await callImpl({ images, format: content.format, model: modelOf(settings?.partnersHub?.content?.ai) });
    const parsed = parseAiResponse(text, content.format);
    if (!parsed.ok) throw new AiError('bad_answer', 'The answer was not JSON');
    if (!Object.keys(parsed.stats).length) throw new AiError(parsed.isStats ? 'unclear' : 'not_stats', 'No number was read');
    content.ai = { ...base, status: 'done', proposed: parsed.stats, unclear: parsed.unclear, error: '', reason: null };
  } catch (error) {
    logger.error(`AI read failed for content ${content._id}: ${error.message}`);
    content.ai = { ...base, status: 'failed', proposed: null, unclear: [], error: String(error.message).slice(0, 200), reason: error.reason ?? 'bad_answer' };
  }
  await content.save();
  return content;
};

/**
 * The team takes the numbers it read (pure): `picked` holds the ones to keep, edited or not. An untouched number
 * is the AI's; one that was changed, or that replaces Meta's, is the team's own. A number the team wrote before stays.
 */
export const takeRead = (content, picked) => {
  const proposed = content.ai?.proposed ?? {};
  const same = {};
  const own = {};
  for (const [key, value] of Object.entries(picked ?? {})) {
    const source = content.statsSource?.[key];
    if (source === 'manual') continue;
    if (value === proposed[key] && source !== 'meta') same[key] = value;
    else if (value !== content.stats?.[key]) own[key] = value;
  }
  const first = mergeStats(content.stats, content.statsSource, same, 'ai');
  const next = mergeStats(first.stats, first.statsSource, own, 'manual');
  return { stats: next.stats, statsSource: next.statsSource, changed: [...first.changed, ...next.changed] };
};
