// src/services/partners/shared.js — small helpers every part of the partner program uses.
import mongoose from 'mongoose';

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

export const oid = (id) => new mongoose.Types.ObjectId(String(id));
/** Two ids (ObjectId or string) are the same. */
export const same = (a, b) => String(a) === String(b);
/** OX-1A2B3: how an order is named to partners and in the dashboard. */
export const orderRef = (id) => (id ? `OX-${String(id).slice(-5).toUpperCase()}` : null);
/** The listed keys the request actually sent. */
export const pick = (body, keys) => Object.fromEntries(keys.filter((key) => body?.[key] !== undefined).map((key) => [key, body[key]]));
/** The text in the reader's language, else the other one. */
export const pickLang = (lang, ar, en) => (lang === 'en' ? en || ar : ar || en);
export const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
