const express = require("express");
const passport = require("passport");
const AuthRefreshToken = require("../models/AuthRefreshToken");
const { requireCsrf } = require("../middleware/csrf");
const { requireAccessToken } = require("../middleware/oauthAuth");
const { randomToken } = require("../utils/crypto");
const { verifyAccessToken } = require("../utils/jwt");
const {
    clearAuthCookies,
    establishAuthenticatedSession,
    getRefreshSession,
    rotateRefreshSession,
    revokeRefreshSession
} = require("../utils/authSession");
const {
    getModelByName,
    getUserRole,
    saveSessionAndRedirect
} = require("../utils/authUser");
const {
    GoogleAuthError,
    authenticateOrCreateGoogleUser,
    verifyGoogleIdToken
} = require("../utils/googleAuth");

const router = express.Router();

function isGoogleOAuthConfigured() {
    return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

function renderErrorOrJson(req, res, status, message, redirectTo = "/login") {
    if (req.accepts("json") && !req.accepts("html")) {
        return res.status(status).json({ error: message });
    }

    req.flash("error", message);
    return saveSessionAndRedirect(req, res, redirectTo);
}

async function completeLogin(req, res, user, options = {}) {
    await establishAuthenticatedSession({
        req,
        res,
        user,
        provider: options.provider || "google",
        providerRefreshToken: options.providerRefreshToken,
        providerAccessToken: options.providerAccessToken
    });
}

function regenerateAndLogin(req, user) {
    return new Promise((resolve, reject) => {
        const performLogin = () => {
            if (req.session) {
                req.session.csrfToken = randomToken(24);
            }
            req.login(user, (loginErr) => {
                if (loginErr) {
                    return reject(loginErr);
                }
                resolve();
            });
        };

        if (req.session && typeof req.session.regenerate === "function") {
            req.session.regenerate((regenErr) => {
                if (regenErr) {
                    return reject(regenErr);
                }
                performLogin();
            });
        } else {
            performLogin();
        }
    });
}

function startGoogleAuth(role, action) {
    const strategy = role === "company" ? "google-company" : "google-farmer";
    const fallbackRedirect = action === "register"
        ? (role === "company" ? "/company/register" : "/farmer/register")
        : (role === "company" ? "/company/login" : "/farmer/login");

    return [
        requireCsrf,
        (req, res, next) => {
            if (!isGoogleOAuthConfigured()) {
                return renderErrorOrJson(req, res, 503, "Google OAuth is not configured on this server.", fallbackRedirect);
            }

            req.session.authAction = action;
            req.session.save((err) => {
                if (err) {
                    return next(err);
                }
                next();
            });
        },
        passport.authenticate(strategy, {
            scope: ["openid", "profile", "email"],
            accessType: "offline",
            prompt: "select_account",
            state: true,
            includeGrantedScopes: true
        })
    ];
}

function googleCallback(strategy, loginFailureRedirect, registerFailureRedirect, incompleteProfileRedirect, successRedirect) {
    return (req, res, next) => {
        const failureRedirect = req.session && req.session.authAction === "register"
            ? registerFailureRedirect
            : loginFailureRedirect;

        if (!isGoogleOAuthConfigured()) {
            return renderErrorOrJson(req, res, 503, "Google OAuth is not configured on this server.", failureRedirect);
        }

        if (req.query && req.query.error) {
            delete req.session.authAction;
            const message = req.query.error === "access_denied"
                ? "Google sign-in was cancelled."
                : "Google sign-in could not be completed. Please try again.";
            return renderErrorOrJson(req, res, 401, message, failureRedirect);
        }

        passport.authenticate(strategy, async (err, user, info) => {
            if (err) {
                console.error("Google OAuth callback error:", err.oauthError || err.message || err);
                delete req.session.authAction;
                return renderErrorOrJson(
                    req,
                    res,
                    502,
                    "Unable to verify your Google account right now. Please try again.",
                    failureRedirect
                );
            }

            if (!user) {
                const failureCode = info && info.code ? info.code : "";
                const suggestedRole = info && info.suggestedRole ? info.suggestedRole : "";
                console.warn("[AUTH] Google OAuth callback denied:", info && info.message ? info.message : "OAuth login failed");
                delete req.session.authAction;

                if (req.session && failureCode === "ROLE_CONFLICT" && suggestedRole) {
                    req.session.authHint = {
                        url: suggestedRole === "company" ? "/company/login" : "/farmer/login",
                        label: suggestedRole === "company" ? "Go to Company Sign In" : "Go to Farmer Sign In"
                    };
                } else if (req.session && failureCode === "NOT_REGISTERED" && suggestedRole) {
                    req.session.authHint = {
                        url: suggestedRole === "company" ? "/company/register" : "/farmer/register",
                        label: suggestedRole === "company" ? "Register as Company with Google" : "Register as Farmer with Google"
                    };
                }

                return renderErrorOrJson(req, res, 401, info && info.message ? info.message : "OAuth login failed", failureRedirect);
            }

            try {
                await regenerateAndLogin(req, user);
                await completeLogin(req, res, user, {
                    provider: "google",
                    providerAccessToken: info && info.oauthTokens ? info.oauthTokens.accessToken : null,
                    providerRefreshToken: info && info.oauthTokens ? info.oauthTokens.refreshToken : null
                });

                if (!user.isProfileCompleted) {
                    req.flash("success", "Google account verified. Please complete your profile details.");
                    return saveSessionAndRedirect(req, res, incompleteProfileRedirect);
                }

                req.flash("success", info && info.isNewUser ? "Google registration successful." : "Google sign-in successful.");
                return saveSessionAndRedirect(req, res, successRedirect);
            } catch (error) {
                next(error);
            }
        })(req, res, next);
    };
}

async function logoutEverywhere(req, res, next, redirectTo = "/") {
    try {
        const refreshToken = req.cookies && req.cookies.refresh_token;
        let revokedSessionId = null;

        if (refreshToken) {
            const session = await getRefreshSession(refreshToken);
            if (session) {
                revokedSessionId = session.sessionId;
                await revokeRefreshSession(session, { revokeProvider: true });
            }
        }

        const accessToken = req.cookies && req.cookies.access_token;
        if (accessToken) {
            try {
                const payload = verifyAccessToken(accessToken);
                if (payload && payload.sid && payload.sid !== revokedSessionId) {
                    const sessionBySid = await AuthRefreshToken.findOne({
                        sessionId: payload.sid,
                        revokedAt: null
                    });
                    if (sessionBySid) {
                        await revokeRefreshSession(sessionBySid, { revokeProvider: true });
                    }
                }
            } catch (_) {
                // Ignore expired/invalid access tokens during logout
            }
        }

        clearAuthCookies(res);
        res.clearCookie("wastetowealth.sid", { path: "/" });

        req.logout((err) => {
            if (err) {
                return next(err);
            }

            const finishLogout = () => {
                if (req.accepts("json") && !req.accepts("html")) {
                    return res.json({ message: "Logged out successfully" });
                }

                res.redirect(redirectTo);
            };

            if (req.session) {
                req.session.destroy(() => finishLogout());
            } else {
                finishLogout();
            }
        });
    } catch (error) {
        next(error);
    }
}

function redirectAuthenticatedUser(req, res) {
    if (!req.isAuthenticated || !req.isAuthenticated() || !req.user) {
        return false;
    }
    const isCompany = getUserRole(req.user) === "company";
    if (req.user.isProfileCompleted === false) {
        res.redirect(isCompany ? "/company/register/complete" : "/farmer/register/complete");
        return true;
    }
    res.redirect(isCompany ? "/companies" : "/farmers");
    return true;
}

router.get("/login", (req, res) => {
    if (redirectAuthenticatedUser(req, res)) return;
    const role = req.query.role === "company" ? "company" : req.query.role === "farmer" ? "farmer" : "";
    res.render("login", { role });
});

router.get("/register", (req, res) => {
    if (redirectAuthenticatedUser(req, res)) return;
    const role = req.query.role === "company" ? "company" : req.query.role === "farmer" ? "farmer" : "";
    res.render("register", { role });
});

router.post("/signup", requireCsrf, (req, res) => {
    const message = "Email and password registration is disabled. Please continue with Google.";
    if (req.accepts("json") && !req.accepts("html")) {
        return res.status(410).json({ error: message });
    }
    req.flash("error", message);
    return saveSessionAndRedirect(req, res, "/register");
});

router.post("/auth/logout", requireCsrf, (req, res, next) => logoutEverywhere(req, res, next));
router.post("/logout", requireCsrf, (req, res, next) => logoutEverywhere(req, res, next));
router.get("/logout", (req, res) => {
    if (req.accepts("json") && !req.accepts("html")) {
        return res.status(405).json({ error: "Use POST /auth/logout with CSRF token" });
    }
    res.redirect("/");
});

router.post("/auth/google/farmer/login", ...startGoogleAuth("farmer", "login"));
router.post("/auth/google/farmer/register", ...startGoogleAuth("farmer", "register"));
router.post("/auth/google/company/login", ...startGoogleAuth("company", "login"));
router.post("/auth/google/company/register", ...startGoogleAuth("company", "register"));

router.get("/auth/google/farmer/login", (req, res) => res.redirect("/farmer/login"));
router.get("/auth/google/farmer/register", (req, res) => res.redirect("/farmer/register"));
router.get("/auth/google/company/login", (req, res) => res.redirect("/company/login"));
router.get("/auth/google/company/register", (req, res) => res.redirect("/company/register"));

router.get(
    "/auth/google/farmer/callback",
    googleCallback("google-farmer", "/farmer/login", "/farmer/register", "/farmer/register/complete", "/farmers")
);

router.get(
    "/auth/google/company/callback",
    googleCallback("google-company", "/company/login", "/company/register", "/company/register/complete", "/companies")
);

router.post("/auth/google/token", requireCsrf, async (req, res, next) => {
    try {
        const { idToken, role, action } = req.body || {};
        if (role !== "farmer" && role !== "company") {
            return res.status(400).json({ error: "Role must be 'farmer' or 'company'." });
        }

        const googleProfile = await verifyGoogleIdToken(idToken);
        const { user } = await authenticateOrCreateGoogleUser({
            googleProfile,
            role,
            action: action === "register" ? "register" : "login"
        });

        await regenerateAndLogin(req, user);
        await completeLogin(req, res, user, { provider: "google" });
        return res.json({
            message: "Google authentication successful",
            isProfileCompleted: Boolean(user.isProfileCompleted),
            redirectTo: !user.isProfileCompleted
                ? (role === "company" ? "/company/register/complete" : "/farmer/register/complete")
                : (role === "company" ? "/companies" : "/farmers"),
            user: {
                id: user._id,
                role: getUserRole(user),
                email: user.email,
                name: user.name || user.companyName,
                picture: user.picture || null
            }
        });
    } catch (error) {
        if (error instanceof GoogleAuthError) {
            return res.status(error.status).json({ error: error.message, code: error.code });
        }
        next(error);
    }
});

router.post("/auth/refresh", requireCsrf, async (req, res) => {
    const refreshToken = req.cookies && req.cookies.refresh_token;
    const session = await getRefreshSession(refreshToken);

    if (!session) {
        clearAuthCookies(res);
        return res.status(401).json({ error: "Refresh token is invalid or expired" });
    }

    const Model = getModelByName(session.userModel);
    const user = Model ? await Model.findById(session.userId) : null;

    if (!user || user.isVerified === false) {
        await revokeRefreshSession(session, { revokeProvider: false });
        clearAuthCookies(res);
        return res.status(401).json({ error: "Authenticated user not found or unverified" });
    }

    await rotateRefreshSession({ req, res, session, user });

    return res.json({
        message: "Session refreshed",
        expiresIn: Number(process.env.AUTH_ACCESS_TOKEN_TTL_SECONDS || 15 * 60)
    });
});

router.get("/profile", async (req, res, next) => {
    const acceptHeader = req.get("accept") || "";
    const wantsJson = req.query.format === "json" || acceptHeader.includes("application/json");

    if (!wantsJson) {
        return next();
    }

    return requireAccessToken(req, res, () => {
        res.json({
            id: req.authUser._id,
            role: getUserRole(req.authUser),
            email: req.authUser.email,
            name: req.authUser.name || req.authUser.companyName,
            provider: req.auth.provider,
            model: req.auth.model
        });
    });
});

module.exports = router;
