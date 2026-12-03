const AuthRefreshToken = require("../models/AuthRefreshToken");
const { ACCESS_COOKIE_NAME } = require("../utils/authSession");
const { findUserByAuthPrincipal } = require("../utils/authUser");
const { JwtValidationError, verifyAccessToken } = require("../utils/jwt");

async function requireAccessToken(req, res, next) {
    try {
        const payload = verifyAccessToken(req.cookies && req.cookies[ACCESS_COOKIE_NAME]);

        if (!payload.sid) {
            return res.status(401).json({ error: "Invalid token session", code: "TOKEN_INVALID" });
        }

        const activeSession = await AuthRefreshToken.findOne({
            sessionId: payload.sid,
            revokedAt: null,
            expiresAt: { $gt: new Date() }
        });

        if (!activeSession) {
            return res.status(401).json({ error: "Session revoked or expired", code: "TOKEN_REVOKED" });
        }

        const user = await findUserByAuthPrincipal(payload);

        if (!user || user.isVerified === false) {
            return res.status(401).json({ error: "Authenticated user not found or unverified" });
        }

        req.auth = payload;
        req.authUser = user;
        next();
    } catch (error) {
        if (error instanceof JwtValidationError) {
            return res.status(error.status).json({ error: error.message, code: error.code });
        }

        next(error);
    }
}

module.exports = {
    requireAccessToken
};
