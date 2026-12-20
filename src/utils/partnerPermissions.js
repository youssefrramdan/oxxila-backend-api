// src/utils/partnerPermissions.js
//
// Money about partners (balances, commissions, withdrawals, payout accounts) is only for admins who
// can read the "partnerPayouts" tab. Responses that mix it with other data check this and leave the
// money out.
import { userHasPermission } from './adminRole.js';

export const canSeePartnerMoney = (req) => userHasPermission(req.user, 'partnerPayouts', 'read');
export const canSeePartnerContent = (req) => userHasPermission(req.user, 'partnerContent', 'read');
