function securityHeaders(req, res, next) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

    if (process.env.NODE_ENV === "production") {
        res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }

    next();
}

function createRateLimiter({
    windowMs = 15 * 60 * 1000,
    max = 60,
    keyPrefix = "global",
    message = "Too many requests. Please try again later."
} = {}) {
    const hits = new Map();

    const cleanupTimer = setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of hits.entries()) {
            if (entry.resetAt <= now) {
                hits.delete(key);
            }
        }
    }, Math.min(windowMs, 5 * 60 * 1000));

    if (typeof cleanupTimer.unref === "function") {
        cleanupTimer.unref();
    }

    return (req, res, next) => {
        const now = Date.now();
        const ip = req.ip || req.connection?.remoteAddress || "unknown";
        const key = `${keyPrefix}:${ip}`;
        let entry = hits.get(key);

        if (!entry || entry.resetAt <= now) {
            entry = { count: 0, resetAt: now + windowMs };
            hits.set(key, entry);
        }

        entry.count += 1;

        if (entry.count > max) {
            const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
            res.setHeader("Retry-After", String(retryAfterSeconds));

            if (req.accepts("json") && !req.accepts("html")) {
                return res.status(429).json({ error: message });
            }

            if (typeof req.flash === "function") {
                req.flash("error", message);
            }
            return res.status(429).redirect(req.path === "/" ? "/" : "/login");
        }

        next();
    };
}

module.exports = {
    createRateLimiter,
    securityHeaders
};
