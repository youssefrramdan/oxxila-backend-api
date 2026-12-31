// src/app.js
import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import dotenv from "dotenv";
import morgan from "morgan";
import ApiError from "./utils/apiError.js";
import globalError from "./middlewares/error.middleware.js";
import { requestTiming } from "./middlewares/requestTiming.middleware.js";
import sendResponse from "./utils/apiResponse.js";
import passport from "./config/passport.js";
import authRouter from "./routes/auth.routes.js";
import userRouter from "./routes/user.routes.js";
import categoryRouter from "./routes/category.routes.js";
import subCategoryRouter from "./routes/subCategory.routes.js";
import brandRouter from "./routes/brand.routes.js";
import productRouter from "./routes/product.routes.js";
import searchRouter from "./routes/search.routes.js";
import reviewRouter, { productReviewRouter } from "./routes/review.routes.js";
import faqRouter, { productFaqRouter } from "./routes/faq.routes.js";
import offerRouter from "./routes/offer.routes.js";
import bannerRouter from "./routes/banner.routes.js";
import couponRouter from "./routes/coupon.routes.js";
import promotionRouter from "./routes/promotion.routes.js";
import topBarRouter from "./routes/topBar.routes.js";
import loyaltyRouter from "./routes/loyalty.routes.js";
import partnersRouter from "./routes/partners/index.js";
import shippingAdminRouter from "./routes/shipping.admin.routes.js";
import shippingRouter from "./routes/shipping.routes.js";
import cartRouter from "./routes/cart.routes.js";
import wishlistRouter from "./routes/wishlist.routes.js";
import orderRouter from "./routes/order.routes.js";
import returnRouter from "./routes/return.routes.js";
import giftCardRouter from "./routes/giftCard.routes.js";
import trackingRouter from "./routes/tracking.routes.js";
import dashboardRouter from "./routes/dashboard.routes.js";
import reportsRouter from "./routes/reports.routes.js";
import adminUserRouter from "./routes/adminUser.routes.js";
import adminRoleRouter from "./routes/adminRole.routes.js";
import adminActivityRouter from "./routes/adminActivity.routes.js";
import paymentAdminRouter from "./routes/paymentAdmin.routes.js";
import settingsRouter from "./routes/settings.routes.js";
import seoRouter from "./routes/seo.routes.js";
import storefrontRouter from "./routes/storefront.routes.js";
import mediaRouter from "./routes/media.routes.js";
import contentPageRouter from "./routes/contentPage.routes.js";
import {
  stripeWebhook,
  paymobWebhook,
  paymobRedirect,
  bostaWebhook,
} from "./controllers/payment.controller.js";
import { startBostaCoverageSyncJob } from "./jobs/bostaCoverageSync.job.js";
import { startPartnerMaintenanceJob } from "./jobs/partnerMaintenance.job.js";
import { startPartnerContentJob } from "./jobs/partnerContent.job.js";
import { startPartnerEmailsJob } from "./jobs/partnerEmails.job.js";
import { startReviewRequestsJob } from "./jobs/reviewRequests.job.js";
import { startMediaUploadsJob } from "./jobs/mediaUploads.job.js";
import { metaHandshake, metaWebhook } from "./controllers/metaWebhook.controller.js";
import { isSafeLocal } from "./config/safeLocal.js";

dotenv.config();

if (!isSafeLocal()) {
  startBostaCoverageSyncJob();
  startPartnerMaintenanceJob();
  startPartnerContentJob();
  startMediaUploadsJob();
  startPartnerEmailsJob();
  startReviewRequestsJob();
} else if (process.env.SAFE_LOCAL_META === "1") {
  startPartnerContentJob({ metaOnly: true });
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "..", "public");

const app = express();

// Nginx on the same machine passes the visitor's address; without this every req.ip is 127.0.0.1.
app.set("trust proxy", "loopback");

// Comma-separated allowlist; default is local Angular (`ng serve` → :4200).
// On Heroku set CORS_ORIGIN to include this plus any deployed frontend URLs.
const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:4200")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, cb) => {
      // Browsers forbid Access-Control-Allow-Origin: * when credentials are sent.
      // Reflect only whitelisted origins (see CORS_ORIGIN).
      if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
      return cb(null, false);
    },
    credentials: true,
    exposedHeaders: ["Content-Disposition"],
  }),
);

// Stripe requires the raw body for signature verification.
app.post(
  "/api/v1/webhooks/stripe",
  express.raw({ type: "application/json" }),
  stripeWebhook,
);
app.get("/api/v1/webhooks/paymob", paymobRedirect);
app.post("/api/v1/webhooks/paymob", express.json(), paymobWebhook);
app.post("/api/v1/webhooks/bosta", express.json(), bostaWebhook);
// Meta (story mentions): the signature needs the raw body.
app.get("/api/v1/meta/webhook", metaHandshake);
app.post("/api/v1/meta/webhook", express.raw({ type: "*/*", limit: "1mb" }), metaWebhook);

app.use(express.json());
app.use(requestTiming);
app.use(cookieParser());
// Stateless Passport — only used by OAuth routes to populate req.user.
app.use(passport.initialize());

if (process.env.NODE_ENV === "development") {
  app.use(morgan("dev"));
}

app.get("/", (req, res) => {
  sendResponse(res, { message: "Oxxila API is up and running" });
});

app.get("/reset-password/:token", (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "reset-password.html"));
});

app.use(express.static(PUBLIC_DIR));

app.use("/api/v1/auth", authRouter);
app.use("/api/v1/users", userRouter);
app.use("/api/v1/categories", categoryRouter);
app.use("/api/v1/subcategories", subCategoryRouter);
app.use("/api/v1/brands", brandRouter);
app.use("/api/v1/products/:productId/reviews", productReviewRouter);
app.use("/api/v1/products/:productId/faqs", productFaqRouter);
app.use("/api/v1/search", searchRouter);
app.use("/api/v1/products", productRouter);
app.use("/api/v1/reviews", reviewRouter);
app.use("/api/v1/faqs", faqRouter);
app.use("/api/v1/offers", offerRouter);
app.use("/api/v1/banners", bannerRouter);
app.use("/api/v1/coupons", couponRouter);
app.use("/api/v1/promotions", promotionRouter);
app.use("/api/v1/top-bar", topBarRouter);
app.use("/api/v1/loyalty", loyaltyRouter);
app.use("/api/v1/partners", partnersRouter);
app.use("/api/v1/admin", shippingAdminRouter);
app.use("/api/v1/shipping", shippingRouter);
app.use("/api/v1/cart", cartRouter);
app.use("/api/v1/wishlist", wishlistRouter);
app.use("/api/v1/orders", orderRouter);
app.use("/api/v1/returns", returnRouter);
app.use("/api/v1/gift-cards", giftCardRouter);
app.use("/api/v1/track", trackingRouter);
app.use("/api/v1/dashboard", dashboardRouter);
app.use("/api/v1/reports", reportsRouter);
app.use("/api/v1/admins", adminUserRouter);
app.use("/api/v1/admin-roles", adminRoleRouter);
app.use("/api/v1/admin/activity-logs", adminActivityRouter);
app.use("/api/v1/payments", paymentAdminRouter);
app.use("/api/v1/seo", seoRouter);
app.use("/api/v1/storefront", storefrontRouter);
app.use("/api/v1/media", mediaRouter);
app.use("/api/v1/settings/pages", contentPageRouter);
app.use("/api/v1/settings", settingsRouter);

app.all(/(.*)/, (req, res, next) => {
  next(new ApiError(`Route ${req.originalUrl} not found`, 404));
});

app.use(globalError);

export default app;
