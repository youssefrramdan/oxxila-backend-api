// src/routes/partners/guards.js — who may use the team's partner routes.
import { requirePermission } from '../../middlewares/permission.middleware.js';

export const read = requirePermission('partners', 'read');
export const update = requirePermission('partners', 'update');
export const payouts = requirePermission('partnerPayouts', 'read');
export const pay = requirePermission('partnerPayouts', 'update');
export const transfer = requirePermission('partnerTransfers', 'update');
/** One of two permissions is enough. */
const either = (first, second) => (req, res, next) => first(req, res, (error) => (error ? second(req, res, next) : next()));
/** The list of withdrawals and their receipts: who approves and who transfers both work from it. */
export const payoutsOrTransfers = either(payouts, requirePermission('partnerTransfers', 'read'));
export const payOrTransfer = either(pay, transfer);
export const create = requirePermission('partners', 'create');
export const remove = requirePermission('partners', 'delete');
export const cRead = requirePermission('partnerContent', 'read');
export const cUpdate = requirePermission('partnerContent', 'update');
export const cDelete = requirePermission('partnerContent', 'delete');
/** Settings can be saved by whoever may update partners or content. */
export const eitherUpdate = either(update, cUpdate);
