// src/routes/partners/guards.js — who may use the team's partner routes.
import { requirePermission } from '../../middlewares/permission.middleware.js';

export const read = requirePermission('partners', 'read');
export const update = requirePermission('partners', 'update');
export const payouts = requirePermission('partnerPayouts', 'read');
export const pay = requirePermission('partnerPayouts', 'update');
export const create = requirePermission('partners', 'create');
export const remove = requirePermission('partners', 'delete');
export const cRead = requirePermission('partnerContent', 'read');
export const cUpdate = requirePermission('partnerContent', 'update');
export const cDelete = requirePermission('partnerContent', 'delete');
/** Settings can be saved by whoever may update partners or content. */
export const eitherUpdate = (req, res, next) => update(req, res, (error) => (error ? cUpdate(req, res, next) : next()));
