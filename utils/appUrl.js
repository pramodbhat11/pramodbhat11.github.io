const DEFAULT_PROD_BASE_URL = "https://wastetowealth.me";

function getCanonicalBaseUrl() {
    const isProduction = process.env.NODE_ENV === "production";
    const raw = (process.env.APP_BASE_URL || "").trim().replace(/\/+$/, "");

    if (isProduction) {
        if (!raw) {
            return DEFAULT_PROD_BASE_URL;
        }
        try {
            const parsed = new URL(raw);
            if (parsed.protocol !== "https:") {
                console.warn("[CONFIG] Production APP_BASE_URL should use https://. Falling back to https://wastetowealth.me.");
                return DEFAULT_PROD_BASE_URL;
            }
            return `${parsed.protocol}//${parsed.host}`;
        } catch (_) {
            console.warn("[CONFIG] Invalid APP_BASE_URL. Falling back to https://wastetowealth.me.");
            return DEFAULT_PROD_BASE_URL;
        }
    }

    if (raw) {
        try {
            const parsed = new URL(raw);
            return `${parsed.protocol}//${parsed.host}`;
        } catch (_) {
            // Fall through to localhost
        }
    }

    const port = Number(process.env.PORT || 8080);
    return `http://localhost:${port}`;
}

function getAllowedHosts() {
    const hosts = new Set();
    try {
        const canonical = new URL(getCanonicalBaseUrl());
        hosts.add(canonical.host.toLowerCase());
        if (!canonical.hostname.startsWith("www.") && canonical.hostname !== "localhost" && canonical.hostname !== "127.0.0.1") {
            hosts.add(`www.${canonical.host.toLowerCase()}`);
        }
    } catch (_) {
        // Ignore
    }

    if (process.env.NODE_ENV !== "production") {
        const port = Number(process.env.PORT || 8080);
        hosts.add(`localhost:${port}`);
        hosts.add(`127.0.0.1:${port}`);
        hosts.add("localhost");
        hosts.add("127.0.0.1");
    }

    return hosts;
}

function getSafeRedirectTarget(req, candidate, fallback = "/") {
    if (!candidate || typeof candidate !== "string") {
        return fallback;
    }

    const trimmed = candidate.trim();
    if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) {
        return trimmed;
    }

    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return fallback;
        }
        const allowedHosts = getAllowedHosts();
        if (allowedHosts.has(parsed.host.toLowerCase())) {
            return `${parsed.pathname}${parsed.search}`;
        }
    } catch (_) {
        return fallback;
    }

    return fallback;
}

module.exports = {
    DEFAULT_PROD_BASE_URL,
    getAllowedHosts,
    getCanonicalBaseUrl,
    getSafeRedirectTarget
};
