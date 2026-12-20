// src/services/partners/content/tasks.js — reading a task reference sent by the dashboard.

/** Parse a `task` form field: JSON string, object, 'none'. */
export const parseTaskField = (raw) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (raw === 'none') return 'none';
  if (typeof raw === 'object') return raw.kind === 'none' ? 'none' : { kind: raw.kind, item: raw.item };
  try {
    const v = JSON.parse(raw);
    return v?.kind === 'none' ? 'none' : v && v.kind && v.item ? { kind: v.kind, item: v.item } : undefined;
  } catch {
    return undefined;
  }
};
