if (process.env.NODE_ENV !== "production") {
  require("dotenv").config();
}

const https = require("https");
https.globalAgent = new https.Agent({ keepAlive: true, family: 4 });

const express = require("express");
const app = express();
const path = require("path");
const ejsMate = require("ejs-mate");
const mongoose = require("mongoose");
const flash = require("connect-flash");
const session = require("express-session");
const methodOverride = require("method-override");
const passport = require("passport");
const AppSession = require("./models/AppSession");
const MongoSessionStore = require("./utils/mongoSessionStore");
const requestCookies = require("./middleware/requestCookies");
const { ensureCsrfToken } = require("./middleware/csrf");
const { createRateLimiter, securityHeaders } = require("./middleware/security");
const { getCanonicalBaseUrl, getSafeRedirectTarget } = require("./utils/appUrl");

// Models
const FarmersListing = require("./models/FarmersListing");
const CompanyListing = require("./models/CompanyListing");
const Notification = require("./models/Notification");
const Request = require("./models/Request");
const Chat = require("./models/Chat");

// Routes
const farmerRoutes = require("./routes/farmers");
const companyRoutes = require("./routes/companies");
const userRoutes = require("./routes/users");
const requestRoutes = require("./routes/requestRoutes");
const orderRoutes = require("./routes/orderRoutes");
const followRoutes = require("./routes/followRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const messageRoutes = require("./routes/messageRoutes");
const aiRoutes = require("./routes/aiRoutes");

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(securityHeaders);

// MongoDB Connect
const mongoUrl = (process.env.MONGOURL || "").trim();
if (!mongoUrl) {
  console.error("FATAL: MONGOURL environment variable is not configured.");
  if (process.env.NODE_ENV === "production") {
    process.exit(1);
  }
} else if (process.env.NODE_ENV === "production" && /localhost|127\.0\.0\.1/i.test(mongoUrl)) {
  console.error("FATAL: MONGOURL must point to MongoDB Atlas in production, not localhost.");
  process.exit(1);
} else {
  mongoose.connect(mongoUrl, {
    family: 4,
    serverSelectionTimeoutMS: 10000
  })
    .then(() => console.log("MongoDB connected"))
    .catch((err) => console.error("MongoDB connection error:", err.message));
}

mongoose.connection.on("error", (err) => {
  console.error("MongoDB runtime error:", err.message);
});

mongoose.connection.on("disconnected", () => {
  console.warn("MongoDB disconnected.");
});

// Lightweight health-check endpoint for Render (before session/auth middleware)
app.get("/health", (req, res) => {
  const dbConnected = mongoose.connection.readyState === 1;
  const payload = {
    status: dbConnected ? "ok" : "degraded",
    db: dbConnected ? "connected" : "disconnected",
    uptimeSeconds: Math.floor(process.uptime())
  };
  return res.status(dbConnected ? 200 : 503).json(payload);
});

// Setup
app.engine("ejs", ejsMate);
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(express.json({ limit: "1mb" }));
app.use(methodOverride("_method"));
app.use(express.static(path.join(__dirname, "public")));
app.use(requestCookies);

// HTTPS & canonical apex-domain enforcement in production (never trusts raw Host header)
app.use((req, res, next) => {
  if (process.env.NODE_ENV === "production") {
    const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https";
    const canonicalUrl = new URL(getCanonicalBaseUrl());
    const reqHost = String(req.hostname || "").toLowerCase();
    const isWwwVariant = reqHost === `www.${canonicalUrl.hostname.toLowerCase()}`;

    if (!isHttps || isWwwVariant) {
      if (req.method === "GET" || req.method === "HEAD") {
        const targetPath = getSafeRedirectTarget(req, req.originalUrl, "/");
        return res.redirect(301, `${getCanonicalBaseUrl()}${targetPath}`);
      }
      if (!isHttps) {
        return res.status(400).send("HTTPS is required.");
      }
    }
  }
  next();
});

const sessionSecret = process.env.SESSION_SECRET || process.env.SECRET;
if (process.env.NODE_ENV === "production" && (!sessionSecret || sessionSecret === "change-this-session-secret")) {
  throw new Error("SESSION_SECRET must be configured in production.");
}

// Session + Flash
app.use(session({
  name: "wastetowealth.sid",
  store: new MongoSessionStore(AppSession),
  secret: sessionSecret || "change-this-session-secret",
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: Number(process.env.SESSION_TTL_MS || 24 * 60 * 60 * 1000)
  }
}));
app.use(flash());
app.use(ensureCsrfToken);

// Passport setup
require("./config/passport");
app.use(passport.initialize());
app.use(passport.session());

app.use(async (req, res, next) => {
  res.locals.currentUser = req.user;
  res.locals.success = typeof req.flash === "function" ? req.flash("success") : [];
  res.locals.error = typeof req.flash === "function" ? req.flash("error") : [];
  res.locals.authHint = req.session && req.session.authHint ? req.session.authHint : null;
  if (req.session && req.session.authHint) {
    delete req.session.authHint;
  }
  res.locals.csrfToken = req.session ? req.session.csrfToken : "";
  res.locals.unreadNotificationsCount = 0;
  res.locals.unreadMessagesCount = 0;
  res.locals.pendingRequestsCount = 0;

  if (req.isAuthenticated && req.isAuthenticated() && req.user) {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    if (req.method === "GET" && !req.path.startsWith("/css") && !req.path.startsWith("/images") && !req.path.startsWith("/js")) {
      try {
        const userModel = req.user.constructor && req.user.constructor.modelName
          ? req.user.constructor.modelName
          : (req.user.companyName ? "CompanyLogin" : "FarmerLogin");

        const [unreadNotifs, pendingReqs, activeReqs] = await Promise.all([
          Notification.countDocuments({ userId: req.user._id, userModel, read: false }),
          Request.countDocuments({ receiverId: req.user._id, status: "PENDING" }),
          Request.find({
            $or: [{ senderId: req.user._id }, { receiverId: req.user._id }],
            status: { $in: ["PENDING", "COUNTER_OFFERED", "ACCEPTED"] }
          }).select("_id")
        ]);

        let unreadMsgs = 0;
        if (activeReqs.length > 0) {
          unreadMsgs = await Chat.countDocuments({
            requestId: { $in: activeReqs.map((r) => r._id) },
            senderId: { $ne: req.user._id },
            read: false
          });
        }

        res.locals.unreadNotificationsCount = unreadNotifs;
        res.locals.pendingRequestsCount = pendingReqs;
        res.locals.unreadMessagesCount = unreadMsgs;
      } catch (_) {
        // Ignore badge count lookup errors
      }
    }
  }
  next();
});

app.use((req, res, next) => {
  const origRender = res.render.bind(res);
  res.render = function safeRender(view, options, callback) {
    if (res.headersSent) {
      console.warn(`[RENDER-SKIP] Headers already sent before res.render("${view}") on ${req.method} ${req.originalUrl}`);
      return;
    }
    if (typeof options === "function") {
      return origRender(view, options);
    }
    if (typeof callback === "function") {
      return origRender(view, options, callback);
    }
    return origRender(view, options, (err, html) => {
      if (err) {
        return next(err);
      }
      if (res.headersSent) {
        console.warn(`[RENDER-SKIP] Headers sent while rendering "${view}" on ${req.method} ${req.originalUrl}`);
        return;
      }
      return res.send(html);
    });
  };
  next();
});

app.use((req, res, next) => {
  if (/^\/(login|register|farmer\/login|farmer\/register|company\/login|company\/register|auth\/google)/.test(req.path)) {
    res.on("finish", () => {
      const loc = res.getHeader("location");
      console.log(`[AUTH-REQ] ${req.method} ${req.originalUrl} -> ${res.statusCode}${loc ? ` (${loc})` : ""}`);
    });
  }
  next();
});

// Rate limiting on auth and state-changing social/order endpoints
const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  keyPrefix: "auth",
  message: "Too many authentication requests. Please wait a few minutes and try again."
});
const apiMutationLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 80,
  keyPrefix: "api",
  message: "Too many requests. Please slow down and try again."
});

app.use(["/auth", "/login", "/register", "/farmer/login", "/farmer/register", "/company/login", "/company/register"], authLimiter);
app.use(["/request", "/order", "/follow", "/unfollow"], apiMutationLimiter);

// Home Route
app.get("/", async (req, res) => {
  try {
    const canViewListings = Boolean(req.isAuthenticated && req.isAuthenticated() && req.user && req.user.isProfileCompleted !== false);
    const activeFarmerFilter = {
      $and: [
        { $or: [{ status: "ACTIVE" }, { status: { $exists: false } }] },
        { quantity: { $gt: 0 } }
      ]
    };
    const activeCompanyFilter = {
      $and: [
        { $or: [{ status: "ACTIVE" }, { status: { $exists: false } }] },
        { requiredQuantity: { $gt: 0 } }
      ]
    };

    const [totalFarmers, totalCompanies, recentFarmerListings] = await Promise.all([
      FarmersListing.countDocuments(activeFarmerFilter),
      CompanyListing.countDocuments(activeCompanyFilter),
      canViewListings ? FarmersListing.find(activeFarmerFilter).sort({ createdAt: -1, _id: -1 }).limit(3) : Promise.resolve([])
    ]);

    res.render("home", {
      currentUser: req.user,
      totalFarmers,
      totalCompanies,
      recentFarmerListings
    });
  } catch (err) {
    console.error("Homepage error:", err.message);
    res.render("home", {
      currentUser: req.user,
      totalFarmers: 0,
      totalCompanies: 0,
      recentFarmerListings: []
    });
  }
});

// Application Routes
app.use("/", farmerRoutes);
app.use("/", companyRoutes);
app.use("/", userRoutes);
app.use("/", requestRoutes);
app.use("/", orderRoutes);
app.use("/", followRoutes);
app.use("/", notificationRoutes);
app.use("/", messageRoutes);
app.use("/", aiRoutes);

// 404 fallback
app.use((req, res) => {
  if (req.accepts("json") && !req.accepts("html")) {
    return res.status(404).json({ error: "Not found" });
  }
  return res.status(404).render("error", {
    statusCode: 404,
    title: "Page Not Found",
    message: "The page you requested does not exist or may have been moved.",
    currentUser: req.user || null
  });
});

// Safe global error handler
app.use((err, req, res, next) => {
  console.error("Unhandled error:", err && err.stack ? err.stack : err);

  if (res.headersSent) {
    return next(err);
  }

  const statusCode = Number(err && err.status) || 500;
  const isProd = process.env.NODE_ENV === "production";
  const safeMessage = isProd && statusCode >= 500
    ? "Internal server error. Please try again later."
    : (err && err.message ? err.message : "Internal server error");

  if (req.accepts("json") && !req.accepts("html")) {
    return res.status(statusCode).json({ error: safeMessage });
  }

  return res.status(statusCode).render("error", {
    statusCode,
    title: statusCode === 403 ? "Access Denied" : (statusCode === 404 ? "Page Not Found" : "Something Went Wrong"),
    message: safeMessage,
    currentUser: req.user || null
  });
});

const port = Number(process.env.PORT || 8080);
const server = app.listen(port, "0.0.0.0", () => {
  console.log(`Server running at ${port}`);
});

function gracefulShutdown(signal) {
  console.log(`${signal} received. Closing WasteToWealth server gracefully...`);
  server.close(async () => {
    try {
      await mongoose.connection.close(false);
      console.log("MongoDB connection closed.");
    } catch (err) {
      console.error("Error closing MongoDB connection:", err.message);
    }
    process.exit(0);
  });

  setTimeout(() => {
    console.error("Forced shutdown after timeout.");
    process.exit(1);
  }, 10000).unref();
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
