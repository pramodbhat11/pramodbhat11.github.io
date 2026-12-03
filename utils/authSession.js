const { randomUUID } = require("crypto");
const AuthRefreshToken = require("../models/AuthRefreshToken");
const { decryptText, encryptText, randomToken, sha256 } = require("./crypto");
const { clearCookie, setCookie } = require("./cookies");
const { signAccessToken } = require("./jwt");
const { getDisplayName, getUserRole } = require("./authUser");

const ACCESS_COOKIE_NAME = "access_token";
const REFRESH_COOKIE_NAME = "refresh_token";
const CSRF_COOKIE_NAME = "csrf_token";
const REFRESH_TOKEN_TTL_MS = Number(process.env.AUTH_REFRESH_TOKEN_TTL_MS || 7 * 24 * 60 * 60 * 1000);

function isProduction() {
    return process.env.NODE_ENV === "production";
}

function accessCookieOptions() {
    return {
        httpOnly: true,
        secure: isProduction(),
        sameSite: "lax",
        path: "/",
        maxAge: 15 * 60 * 1000
    };
}

function refreshCookieOptions() {
    return {
        httpOnly: true,
        secure: isProduction(),
        sameSite: "strict",
        path: "/auth",
        maxAge: REFRESH_TOKEN_TTL_MS
    };
}

function csrfCookieOptions() {
    return {
        httpOnly: false,
        secure: isProduction(),
        sameSite: "lax",
        path: "/",
        maxAge: REFRESH_TOKEN_TTL_MS
    };
}

function createAccessTokenPayload(user, session) {
    return {
        sub: user._id.toString(),
        sid: session.sessionId,
        model: user.constructor.modelName,
        role: getUserRole(user),
        provider: session.provider,
        email: user.email,
        name: getDisplayName(user)
    };
}

function setAuthCookies(res, { accessToken, refreshToken, csrfToken }) {
    setCookie(res, ACCESS_COOKIE_NAME, accessToken, accessCookieOptions());
    setCookie(res, REFRESH_COOKIE_NAME, refreshToken, refreshCookieOptions());
    setCookie(res, CSRF_COOKIE_NAME, csrfToken, csrfCookieOptions());
}

function clearAuthCookies(res) {
    clearCookie(res, ACCESS_COOKIE_NAME, accessCookieOptions());
    clearCookie(res, REFRESH_COOKIE_NAME, refreshCookieOptions());
    clearCookie(res, CSRF_COOKIE_NAME, csrfCookieOptions());
}

async function establishAuthenticatedSession({ req, res, user, provider = "local", providerRefreshToken = null, providerAccessToken = null }) {
    if (req.session && !req.session.csrfToken) {
        req.session.csrfToken = randomToken(24);
    }

    const rawRefreshToken = randomToken(48);
    const session = await AuthRefreshToken.create({
        sessionId: randomUUID(),
        userId: user._id,
        userModel: user.constructor.modelName,
        role: getUserRole(user),
        provider,
        tokenHash: sha256(rawRefreshToken),
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
        lastUsedAt: new Date(),
        providerRefreshToken: encryptText(providerRefreshToken),
        providerAccessToken: encryptText(providerAccessToken)
    });

    const accessToken = signAccessToken(createAccessTokenPayload(user, session));
    setAuthCookies(res, {
        accessToken,
        refreshToken: rawRefreshToken,
        csrfToken: req.session ? req.session.csrfToken : randomToken(24)
    });

    return session;
}

async function getRefreshSession(rawRefreshToken) {
    if (!rawRefreshToken) {
        return null;
    }

    const session = await AuthRefreshToken.findOne({
        tokenHash: sha256(rawRefreshToken),
        revokedAt: null
    });

    if (!session) {
        return null;
    }

    if (session.expiresAt.getTime() <= Date.now()) {
        session.revokedAt = new Date();
        await session.save();
        return null;
    }

    return session;
}

async function rotateRefreshSession({ req, res, session, user }) {
    if (req.session && !req.session.csrfToken) {
        req.session.csrfToken = randomToken(24);
    }

    const rawRefreshToken = randomToken(48);
    session.tokenHash = sha256(rawRefreshToken);
    session.expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);
    session.lastUsedAt = new Date();
    await session.save();

    const accessToken = signAccessToken(createAccessTokenPayload(user, session));
    setAuthCookies(res, {
        accessToken,
        refreshToken: rawRefreshToken,
        csrfToken: req.session ? req.session.csrfToken : randomToken(24)
    });

    return session;
}

async function revokeGoogleToken(session) {
    const candidateToken = decryptText(session.providerRefreshToken) || decryptText(session.providerAccessToken);

    if (!candidateToken) {
        return;
    }

    try {
        const body = new URLSearchParams({ token: candidateToken });
        await fetch("https://oauth2.googleapis.com/revoke", {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded"
            },
            body
        });
    } catch (error) {
        console.error("Google token revocation failed:", error.message);
    }
}

async function revokeRefreshSession(session, options = {}) {
    if (!session || session.revokedAt) {
        return;
    }

    session.revokedAt = new Date();
    await session.save();

    if (options.revokeProvider !== false && session.provider === "google") {
        await revokeGoogleToken(session);
    }
}

module.exports = {
    ACCESS_COOKIE_NAME,
    CSRF_COOKIE_NAME,
    REFRESH_COOKIE_NAME,
    clearAuthCookies,
    establishAuthenticatedSession,
    getRefreshSession,
    rotateRefreshSession,
    revokeRefreshSession
};
