// src/routes/order.routes.js
import { Router } from "express";
import {
  createOrder,
  createGuestOrder,
  findGuestOrder,
  getGuestOrder,
  loadGuestOrder,
  createOrderB2B,
  getMyOrders,
  getMyOrder,
  getOrders,
  getOrder,
  updateOrderStatus,
  refundOrder,
  cancelOrder,
} from "../controllers/order.controller.js";
import {
  createGuestPaymentSession,
  createPaymentSession,
  getGuestPaymentSessionStatus,
  getPaymentSessionStatus,
} from "../controllers/payment.controller.js";
import {
  createOrderValidator,
  createGuestOrderValidator,
  createGuestPaymentSessionValidator,
  createOrderB2BValidator,
  createPaymentSessionValidator,
  paymentSessionIdParamValidator,
  orderIdParamValidator,
  updateOrderStatusValidator,
  refundOrderValidator,
  cancelOrderValidator,
} from "../validators/order.validator.js";
import { protectedRoutes, allowTo } from "../middlewares/auth.middleware.js";
import { requirePermission } from "../middlewares/permission.middleware.js";
import { rateLimit } from "../middlewares/rateLimit.middleware.js";

import { normalizePhone } from "../utils/phoneNumber.js";

const router = Router();

// Checkout without an account. Mobile networks share IPs, so the per-IP limit is loose and the
// per-phone one is tight.
const HOUR = 60 * 60 * 1000;
const guestLimits = [
  rateLimit({ max: 60, windowMs: HOUR }),
  rateLimit({ max: 15, windowMs: HOUR, key: (req) => normalizePhone(req.body?.phone) || req.ip }),
];
router.post("/guest", ...guestLimits, createGuestOrderValidator, createGuestOrder);
router.post(
  "/guest/payment-session",
  ...guestLimits,
  createGuestPaymentSessionValidator,
  createGuestPaymentSession,
);
router.get(
  "/guest/payment-session/:id",
  paymentSessionIdParamValidator,
  getGuestPaymentSessionStatus,
);
// Few tries per phone: the number is short, so it must not be guessable.
router.post(
  "/guest/find",
  rateLimit({ max: 30, windowMs: HOUR }),
  rateLimit({ max: 10, windowMs: HOUR, key: (req) => normalizePhone(req.body?.phone) || req.ip }),
  findGuestOrder,
);
router.get("/guest/:id", orderIdParamValidator, loadGuestOrder, getGuestOrder);
router.patch("/guest/:id/cancel", cancelOrderValidator, loadGuestOrder, cancelOrder);

router.use(protectedRoutes);

router.post(
  "/payment-session",
  createPaymentSessionValidator,
  createPaymentSession,
);
router.get(
  "/payment-session/:id",
  paymentSessionIdParamValidator,
  getPaymentSessionStatus,
);
router.post("/", createOrderValidator, createOrder);
router.get("/my-orders", getMyOrders);
router.get("/my-orders/:id", orderIdParamValidator, getMyOrder);
router.patch("/:id/cancel", cancelOrderValidator, cancelOrder);

router.use(allowTo("admin"));

router.get("/", requirePermission("orders", "read"), getOrders);
router.post(
  "/b2b",
  requirePermission("orders", "create"),
  createOrderB2BValidator,
  createOrderB2B,
);
router.post(
  "/:id/refund",
  requirePermission("orders", "update"),
  refundOrderValidator,
  refundOrder,
);
router.patch(
  "/:id/status",
  requirePermission("orders", "update"),
  updateOrderStatusValidator,
  updateOrderStatus,
);
router.get("/:id", requirePermission("orders", "read"), orderIdParamValidator, getOrder);

export default router;
