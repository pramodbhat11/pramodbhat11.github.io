const https = require("https");
const passport = require("passport");
const GoogleStrategy = require("passport-google-oauth20").Strategy;
const FarmerLogin = require("../models/farmerlogin");
const CompanyLogin = require("../models/companylogin");
const { getCanonicalBaseUrl } = require("../utils/appUrl");
const {
    GoogleAuthError,
    authenticateOrCreateGoogleUser,
    verifyGoogleIdToken
} = require("../utils/googleAuth");
require("dotenv").config();

function getGoogleCallbackUrl(callbackPath) {
    if (process.env.NODE_ENV === "production") {
        return `${getCanonicalBaseUrl()}${callbackPath}`;
    }

    const rawBaseUrl = (process.env.APP_BASE_URL || "").trim().replace(/\/+$/, "");
    if (rawBaseUrl && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(rawBaseUrl)) {
        return `${rawBaseUrl}${callbackPath}`;
    }

    return callbackPath;
}

// ================= GOOGLE OAUTH STRATEGIES =================

function extractVerifiedProfileFromUserInfo(profile) {
    const emailEntry = Array.isArray(profile.emails) ? profile.emails[0] : null;
    const rawJson = profile._json || {};
    const email = (emailEntry && emailEntry.value) || rawJson.email;
    const isEmailVerified =
        (emailEntry && emailEntry.verified === true) ||
        rawJson.email_verified === true;

    if (!profile.id || !email || !isEmailVerified) {
        throw new GoogleAuthError("Google account email must be verified.", 403, "GOOGLE_EMAIL_UNVERIFIED");
    }

    const pictureEntry = Array.isArray(profile.photos) ? profile.photos[0] : null;

    return {
        sub: profile.id,
        email: String(email).toLowerCase().trim(),
        name: profile.displayName || rawJson.name || String(email).split("@")[0],
        picture: (pictureEntry && pictureEntry.value) || rawJson.picture || null,
        emailVerified: true
    };
}

const handleGoogleAuth = async (req, accessToken, refreshToken, params, profile, done, role) => {
    try {
        const googleProfile = params && params.id_token
            ? await verifyGoogleIdToken(params.id_token)
            : extractVerifiedProfileFromUserInfo(profile);

        const action = req.session && req.session.authAction === "register" ? "register" : "login";
        const { user, isNewUser } = await authenticateOrCreateGoogleUser({
            googleProfile,
            role,
            action
        });

        const authInfo = {
            isNewUser,
            oauthTokens: {
                provider: "google",
                accessToken,
                refreshToken
            }
        };

        return done(null, user, authInfo);
    } catch (err) {
        if (err instanceof GoogleAuthError) {
            return done(null, false, {
                message: err.message,
                code: err.code,
                suggestedRole: err.suggestedRole || null
            });
        }
        return done(err, null);
    }
};

if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    const ipv4HttpsAgent = new https.Agent({ keepAlive: true, family: 4 });

    const googleFarmerStrategy = new GoogleStrategy({
        clientID: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        callbackURL: getGoogleCallbackUrl("/auth/google/farmer/callback"),
        proxy: true,
        pkce: true,
        state: true,
        passReqToCallback: true
    }, function (req, accessToken, refreshToken, params, profile, done) {
        handleGoogleAuth(req, accessToken, refreshToken, params, profile, done, "farmer");
    });
    if (googleFarmerStrategy._oauth2 && typeof googleFarmerStrategy._oauth2.setAgent === "function") {
        googleFarmerStrategy._oauth2.setAgent(ipv4HttpsAgent);
    }
    passport.use("google-farmer", googleFarmerStrategy);

    const googleCompanyStrategy = new GoogleStrategy({
        clientID: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        callbackURL: getGoogleCallbackUrl("/auth/google/company/callback"),
        proxy: true,
        pkce: true,
        state: true,
        passReqToCallback: true
    }, function (req, accessToken, refreshToken, params, profile, done) {
        handleGoogleAuth(req, accessToken, refreshToken, params, profile, done, "company");
    });
    if (googleCompanyStrategy._oauth2 && typeof googleCompanyStrategy._oauth2.setAgent === "function") {
        googleCompanyStrategy._oauth2.setAgent(ipv4HttpsAgent);
    }
    passport.use("google-company", googleCompanyStrategy);
} else {
    console.warn("WARNING: GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET missing. Google OAuth is disabled.");
}

// ================= SERIALIZATION =================
passport.serializeUser((user, done) => {
    done(null, { id: user.id, model: user.constructor.modelName });
});

passport.deserializeUser(async (obj, done) => {
    try {
        let user;
        if (obj && obj.model === "FarmerLogin") {
            user = await FarmerLogin.findById(obj.id);
        } else if (obj && obj.model === "CompanyLogin") {
            user = await CompanyLogin.findById(obj.id);
        }
        done(null, user || false);
    } catch (err) {
        done(err, null);
    }
});

module.exports = passport;
module.exports.getGoogleCallbackUrl = getGoogleCallbackUrl;
