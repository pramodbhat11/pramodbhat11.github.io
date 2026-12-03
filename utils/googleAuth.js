const { OAuth2Client } = require("google-auth-library");
const FarmerLogin = require("../models/farmerlogin");
const CompanyLogin = require("../models/companylogin");
const { getRegisterModelByRole, syncRoleRegistration } = require("./authUser");

const VALID_GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

class GoogleAuthError extends Error {
    constructor(message, status = 401, code = "GOOGLE_AUTH_FAILED", suggestedRole = null) {
        super(message);
        this.name = "GoogleAuthError";
        this.status = status;
        this.code = code;
        this.suggestedRole = suggestedRole;
    }
}

function getGoogleClient() {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
        throw new GoogleAuthError("Google OAuth is not configured on the server.", 500, "OAUTH_MISCONFIGURED");
    }
    return { client: new OAuth2Client(clientId), clientId };
}

/**
 * Verifies a Google OAuth2 / GIS ID token using Google's official library.
 * Validates signature, issuer, audience, expiration, and verified email.
 */
async function verifyGoogleIdToken(idToken) {
    if (!idToken || typeof idToken !== "string") {
        throw new GoogleAuthError("Missing Google ID token.", 400, "ID_TOKEN_MISSING");
    }

    const { client, clientId } = getGoogleClient();

    let ticket;
    try {
        ticket = await client.verifyIdToken({
            idToken,
            audience: clientId
        });
    } catch (err) {
        const message = err && err.message ? err.message : "";
        if (/used too late|expired/i.test(message)) {
            throw new GoogleAuthError("Google sign-in token expired. Please try again.", 401, "ID_TOKEN_EXPIRED");
        }
        if (/wrong recipient|audience/i.test(message)) {
            throw new GoogleAuthError("Google token audience mismatch.", 401, "ID_TOKEN_AUDIENCE_INVALID");
        }
        throw new GoogleAuthError("Invalid Google ID token.", 401, "ID_TOKEN_INVALID");
    }

    const payload = ticket.getPayload();
    if (!payload || !payload.sub) {
        throw new GoogleAuthError("Invalid Google token payload.", 401, "ID_TOKEN_INVALID");
    }

    if (!VALID_GOOGLE_ISSUERS.has(payload.iss)) {
        throw new GoogleAuthError("Invalid Google token issuer.", 401, "ID_TOKEN_ISSUER_INVALID");
    }

    if (payload.aud !== clientId) {
        throw new GoogleAuthError("Invalid Google token audience.", 401, "ID_TOKEN_AUDIENCE_INVALID");
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (!payload.exp || nowSeconds >= payload.exp) {
        throw new GoogleAuthError("Google sign-in token expired. Please try again.", 401, "ID_TOKEN_EXPIRED");
    }

    if (!payload.email || payload.email_verified !== true) {
        throw new GoogleAuthError("Google account email must be verified.", 403, "GOOGLE_EMAIL_UNVERIFIED");
    }

    return {
        sub: payload.sub,
        email: payload.email.toLowerCase().trim(),
        name: payload.name || payload.email.split("@")[0],
        picture: payload.picture || null,
        emailVerified: true
    };
}

/**
 * Authenticates an existing Google user or creates a new Google-authenticated user
 * for the requested role. Never changes an existing user's role or creates duplicates.
 */
async function authenticateOrCreateGoogleUser({ googleProfile, role, action = "login" }) {
    if (!googleProfile || !googleProfile.sub || !googleProfile.email) {
        throw new GoogleAuthError("Incomplete Google profile received.", 400, "GOOGLE_PROFILE_INVALID");
    }

    if (googleProfile.emailVerified !== true) {
        throw new GoogleAuthError("Google account email must be verified.", 403, "GOOGLE_EMAIL_UNVERIFIED");
    }

    if (role !== "farmer" && role !== "company") {
        throw new GoogleAuthError("Invalid role.", 400, "INVALID_ROLE");
    }

    const normalizedEmail = googleProfile.email.toLowerCase().trim();
    const isCompany = role === "company";
    const otherRole = isCompany ? "farmer" : "company";
    const Model = isCompany ? CompanyLogin : FarmerLogin;
    const OtherModel = isCompany ? FarmerLogin : CompanyLogin;
    const OtherRegisterModel = getRegisterModelByRole(otherRole);
    const roleLabel = isCompany ? "Company" : "Farmer";
    const otherRoleLabel = isCompany ? "Farmer" : "Company";

    const lookupQuery = {
        $or: [
            { googleId: googleProfile.sub },
            { email: normalizedEmail }
        ]
    };

    const [sameRoleUser, otherRoleUser, otherRegisterRecord] = await Promise.all([
        Model.findOne(lookupQuery).select("+hash"),
        OtherModel.findOne(lookupQuery).select("+hash"),
        OtherRegisterModel.findOne({ email: normalizedEmail })
    ]);

    if (otherRoleUser && (otherRoleUser.isProfileCompleted !== false || otherRoleUser.authProvider === "google" || Boolean(otherRoleUser.googleId))) {
        throw new GoogleAuthError(
            `This Google account is already registered as a ${otherRoleLabel}. You cannot change roles or sign in as a ${roleLabel}. Please use ${otherRoleLabel} Sign In.`,
            409,
            "ROLE_CONFLICT",
            otherRole
        );
    }

    if (otherRegisterRecord) {
        if (otherRoleUser) {
            throw new GoogleAuthError(
                `This Google account is already registered as a ${otherRoleLabel}. You cannot change roles or sign in as a ${roleLabel}. Please use ${otherRoleLabel} Sign In.`,
                409,
                "ROLE_CONFLICT",
                otherRole
            );
        }
        await OtherRegisterModel.deleteOne({ _id: otherRegisterRecord._id });
    }

    if (sameRoleUser) {
        if (sameRoleUser.googleId && sameRoleUser.googleId !== googleProfile.sub) {
            throw new GoogleAuthError(
                "This email is already linked to a different Google account.",
                409,
                "GOOGLE_SUB_MISMATCH"
            );
        }

        // Do not silently link unverified legacy accounts that have no verified googleId
        const isUnverifiedLegacyStub =
            sameRoleUser.authProvider !== "google" &&
            !sameRoleUser.googleId &&
            sameRoleUser.isVerified === false;

        if (isUnverifiedLegacyStub) {
            if (action !== "register") {
                throw new GoogleAuthError(
                    `No verified ${roleLabel} account found for this Google account. Please register as a ${roleLabel} first.`,
                    403,
                    "NOT_REGISTERED",
                    role
                );
            }
            await Model.deleteOne({ _id: sameRoleUser._id });
        } else {
            let dirty = false;
            if (!sameRoleUser.googleId) {
                // Safe link: stored legacy account was already verified and Google verified the same email
                sameRoleUser.googleId = googleProfile.sub;
                dirty = true;
            }
            if (googleProfile.picture && sameRoleUser.picture !== googleProfile.picture) {
                sameRoleUser.picture = googleProfile.picture;
                dirty = true;
            }
            if (sameRoleUser.isVerified !== true) {
                sameRoleUser.isVerified = true;
                dirty = true;
            }
            if (dirty) {
                await sameRoleUser.save();
            }

            await syncRoleRegistration({
                role,
                user: sameRoleUser,
                isCompleted: sameRoleUser.isProfileCompleted !== false
            });

            return { user: sameRoleUser, isNewUser: false };
        }
    }

    if (action !== "register") {
        throw new GoogleAuthError(
            `No ${roleLabel} account found for this Google account. Please register first.`,
            403,
            "NOT_REGISTERED",
            role
        );
    }

    if (otherRoleUser) {
        await OtherModel.deleteOne({ _id: otherRoleUser._id });
    }

    const newUserData = isCompany
        ? {
            companyName: googleProfile.name,
            ownerName: googleProfile.name,
            email: normalizedEmail,
            googleId: googleProfile.sub,
            picture: googleProfile.picture,
            authProvider: "google",
            isVerified: true,
            isProfileCompleted: false
        }
        : {
            name: googleProfile.name,
            email: normalizedEmail,
            googleId: googleProfile.sub,
            picture: googleProfile.picture,
            authProvider: "google",
            mobileNumber: "PENDING",
            isVerified: true,
            isProfileCompleted: false
        };

    const createdUser = await Model.create(newUserData);

    await syncRoleRegistration({
        role,
        user: createdUser,
        isCompleted: false,
        setRegisteredAt: true
    });

    return { user: createdUser, isNewUser: true };
}

module.exports = {
    GoogleAuthError,
    authenticateOrCreateGoogleUser,
    verifyGoogleIdToken
};
