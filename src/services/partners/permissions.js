// src/services/partners/permissions.js
//
// Money about partners (balances, commissions, withdrawals, payout accounts) is only for admins who
// can read the "partnerPayouts" tab. Responses that mix it with other data check this and leave the
// money out.
import { userHasPermission } from '../../utils/adminRole.js';

export const canSeePartnerMoney = (req) => userHasPermission(req.user, 'partnerPayouts', 'read');
/** May approve or reject a withdrawal; sending the money is `partnerTransfers`. */
export const canDecidePayouts = (req) => userHasPermission(req.user, 'partnerPayouts', 'update');
export const canSeePartnerContent = (req) => userHasPermission(req.user, 'partnerContent', 'read');
