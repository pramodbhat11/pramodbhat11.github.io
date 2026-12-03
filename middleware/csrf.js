const { randomToken } = require("../utils/crypto");
const { CSRF_COOKIE_NAME } = require("../utils/authSession");
const { setCookie } = require("../utils/cookies");
const { getSafeRedirectTarget } = require("../utils/appUrl");

function csrfCookieOptions() {
    return {
        httpOnly: false,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/"
    };
}

function ensureCsrfToken(req, res, next) {
    if (!req.session.csrfToken) {
        req.session.csrfToken = randomToken(24);
    }

    setCookie(res, CSRF_COOKIE_NAME, req.session.csrfToken, csrfCookieOptions());
    res.locals.csrfToken = req.session.csrfToken;
    next();
}

function requireCsrf(req, res, next) {
    const submittedToken = req.get("x-csrf-token") || req.body._csrf;
    const cookieToken = req.cookies ? req.cookies[CSRF_COOKIE_NAME] : null;

    if (!submittedToken || !cookieToken || !req.session.csrfToken ||
        submittedToken !== cookieToken || submittedToken !== req.session.csrfToken) {
        console.warn(`[AUTH] CSRF validation failed on ${req.method} ${req.originalUrl}`);
        if (req.accepts("html")) {
            req.flash("error", "Security validation failed. Please try again.");
            const safeRedirect = getSafeRedirectTarget(req, req.get("referer"), "/login");
            if (req.session && typeof req.session.save === "function") {
                return req.session.save(() => res.redirect(safeRedirect));
            }
            return res.redirect(safeRedirect);
        }

        return res.status(403).json({ error: "Invalid CSRF token" });
    }

    next();
}

module.exports = {
    ensureCsrfToken,
    requireCsrf
};
