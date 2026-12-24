// src/controllers/partners/workReview.controller.js — what is promised to partners now, and the free products they got.
import asyncHandler from 'express-async-handler';
import { canDecidePayouts, canSeePartnerMoney } from '../../services/partners/permissions.js';
import { freeProducts, reviewWork } from '../../services/partners/workReview.js';
import { userHasPermission } from '../../utils/adminRole.js';
import sendResponse from '../../utils/apiResponse.js';

const canSeeCosts = (req) => userHasPermission(req.user, 'productCosts', 'read');

/** The same row for someone who may not see partner money: what it is and where it stands. */
const withoutMoney = ({ budget: _b, max: _m, used: _u, paid: _p, ...row }) => ({ ...row, ...(row.levels ? { levels: row.levels.map((l) => (l.rewardType === 'cash' ? { ...l, value: null } : l)) } : {}) });

/** @route GET /api/v1/partners/work-review */
export const getWorkReview = asyncHandler(async (req, res) => {
  const money = canSeePartnerMoney(req);
  const { rows, stock } = await reviewWork({ cost: canSeeCosts(req) });
  sendResponse(res, { message: 'Work review', data: { money, canApprove: canDecidePayouts(req), rows: money ? rows : rows.map(withoutMoney), stock } });
});

/** @route GET /api/v1/partners/free-products?page=&partner= */
export const getFreeProducts = asyncHandler(async (req, res) => {
  sendResponse(res, { message: 'Free products', data: await freeProducts({ page: Number(req.query.page) || 1, partner: req.query.partner || null, cost: canSeeCosts(req) }) });
});
