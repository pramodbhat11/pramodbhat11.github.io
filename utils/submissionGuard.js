const { randomUUID } = require("crypto");

const MAX_TOKENS_PER_SCOPE = 10;
const inFlightTokens = new Set();

function issueSubmissionToken(req, scope) {
    const token = randomUUID();
    if (req.session) {
        if (!req.session.submissionTokens || typeof req.session.submissionTokens !== "object") {
            req.session.submissionTokens = {};
        }
        const existing = Array.isArray(req.session.submissionTokens[scope])
            ? req.session.submissionTokens[scope]
            : [];
        req.session.submissionTokens[scope] = [...existing.slice(-(MAX_TOKENS_PER_SCOPE - 1)), token];
    }
    return token;
}

function acquireSubmissionToken(req, scope, rawToken) {
    const token = typeof rawToken === "string" ? rawToken.trim() : "";
    if (!token || !req.session || !req.session.submissionTokens) {
        return { ok: false, release: () => {} };
    }

    const scopeTokens = req.session.submissionTokens[scope];
    if (!Array.isArray(scopeTokens) || !scopeTokens.includes(token)) {
        return { ok: false, release: () => {} };
    }

    const flightKey = `${req.sessionID || (req.user && req.user._id) || "anon"}:${scope}:${token}`;
    if (inFlightTokens.has(flightKey)) {
        return { ok: false, release: () => {} };
    }

    inFlightTokens.add(flightKey);
    req.session.submissionTokens[scope] = scopeTokens.filter((t) => t !== token);

    return {
        ok: true,
        release: () => inFlightTokens.delete(flightKey)
    };
}

module.exports = {
    acquireSubmissionToken,
    issueSubmissionToken
};
