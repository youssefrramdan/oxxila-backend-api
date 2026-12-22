// src/services/partners/knowledge/fill.js
//
// Numbers the team changes in the settings are written in the texts as {أقل سحب} / {min withdrawal}, and filled
// when a text is read, so a guide never says an old number. Any other {word} is left as it is.
const NUMBERS = [
  [['أقل سحب', 'min withdrawal'], (s) => s.partnerMinWithdrawal ?? 500],
  [['أيام التحويل', 'payout days'], (s) => s.partnerPayoutDays ?? 3],
  [['أيام الزيادة', 'extra days'], (s) => s.partnersHub?.content?.extendDays ?? 7],
  [['ساعات التأكيد', 'confirm hours'], (s) => s.partnersHub?.content?.autoConfirmHours ?? 24],
];

/** Settings → a function that fills every text inside a value (string, list or object). */
export const filler = (settings) => {
  const values = new Map(NUMBERS.flatMap(([names, read]) => names.map((name) => [name, Number(read(settings)).toLocaleString('en-US')])));
  const one = (text) => text.replace(/\{([^{}]+)\}/g, (all, name) => values.get(name.trim()) ?? all);
  const fill = (value) => {
    if (typeof value === 'string') return one(value);
    if (Array.isArray(value)) return value.map(fill);
    if (value && Object.getPrototypeOf(value) === Object.prototype) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
    return value;
  };
  return fill;
};
