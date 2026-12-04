const crypto = require("crypto");
const { randomUUID } = require("crypto");
const { encode, decode } = require("./base64url");

const ACCESS_TOKEN_TTL_SECONDS = Number(process.env.AUTH_ACCESS_TOKEN_TTL_SECONDS || 15 * 60);
const JWT_ISSUER = process.env.AUTH_JWT_ISSUER || "wastetowealth-auth";
const JWT_AUDIENCE = process.env.AUTH_JWT_AUDIENCE || "wastetowealth-web";

class JwtValidationError extends Error {
    constructor(message, code, status = 401) {
        super(message);
        this.name = "JwtValidationError";
        this.code = code;
        this.status = status;
    }
}

function getJwtSecret() {
    const secret = process.env.AUTH_JWT_SECRET || process.env.SECRET || process.env.SESSION_SECRET;

    if (!secret) {
        throw new Error("Missing AUTH_JWT_SECRET");
    }

    return secret;
}

function signSegment(value) {
    return encode(Buffer.from(JSON.stringify(value)));
}

function signAccessToken(claims = {}, options = {}) {
    const now = Math.floor(Date.now() / 1000);
    const ttlSeconds = Number(options.ttlSeconds || ACCESS_TOKEN_TTL_SECONDS);
    const header = { alg: "HS256", typ: "JWT" };
    const payload = {
        iss: JWT_ISSUER,
        aud: JWT_AUDIENCE,
        iat: now,
        nbf: now,
        exp: now + ttlSeconds,
        jti: randomUUID(),
        ...claims
    };

    const encodedHeader = signSegment(header);
    const encodedPayload = signSegment(payload);
    const signature = crypto
        .createHmac("sha256", getJwtSecret())
        .update(`${encodedHeader}.${encodedPayload}`)
        .digest();

    return `${encodedHeader}.${encodedPayload}.${encode(signature)}`;
}

function verifyAccessToken(token) {
    if (!token) {
        throw new JwtValidationError("Missing access token", "TOKEN_MISSING");
    }

    const parts = token.split(".");
    if (parts.length !== 3) {
        throw new JwtValidationError("Malformed access token", "TOKEN_MALFORMED");
    }

    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const expectedSignature = crypto
        .createHmac("sha256", getJwtSecret())
        .update(`${encodedHeader}.${encodedPayload}`)
        .digest();
    const actualSignature = decode(encodedSignature);

    if (actualSignature.length !== expectedSignature.length ||
        !crypto.timingSafeEqual(actualSignature, expectedSignature)) {
        throw new JwtValidationError("Invalid token signature", "TOKEN_INVALID");
    }

    const header = JSON.parse(decode(encodedHeader).toString("utf8"));
    if (header.alg !== "HS256") {
        throw new JwtValidationError("Unexpected token algorithm", "TOKEN_INVALID");
    }

    const payload = JSON.parse(decode(encodedPayload).toString("utf8"));
    const now = Math.floor(Date.now() / 1000);

    if (payload.iss !== JWT_ISSUER) {
        throw new JwtValidationError("Invalid token issuer", "TOKEN_INVALID");
    }

    if (payload.aud !== JWT_AUDIENCE) {
        throw new JwtValidationError("Invalid token audience", "TOKEN_INVALID");
    }

    if (payload.nbf && now < payload.nbf) {
        throw new JwtValidationError("Token is not active yet", "TOKEN_INVALID");
    }

    if (!payload.exp || now >= payload.exp) {
        throw new JwtValidationError("Access token expired", "TOKEN_EXPIRED");
    }

    return payload;
}

module.exports = {
    ACCESS_TOKEN_TTL_SECONDS,
    JWT_AUDIENCE,
    JWT_ISSUER,
    JwtValidationError,
    signAccessToken,
    verifyAccessToken
};
