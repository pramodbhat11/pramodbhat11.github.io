function denyAccess(req, res, status, message, redirectTo) {
    if (req.accepts("json") && !req.accepts("html")) {
        return res.status(status).json({ error: message });
    }
    req.flash("error", message);
    return res.redirect(redirectTo);
}

function requireCompletedProfile(req, res, completeUrl) {
    if (req.user && req.user.isProfileCompleted === false) {
        if (req.accepts("json") && !req.accepts("html")) {
            return res.status(403).json({
                error: "Please complete your profile before continuing.",
                redirectTo: completeUrl
            });
        }
        req.flash("error", "Please complete your profile details to continue.");
        return res.redirect(completeUrl);
    }
    return null;
}

module.exports.farmerAuth = (req, res, next) => {
    if (!req.isAuthenticated() || !req.user) {
        return denyAccess(req, res, 401, "Please sign in with Google as a farmer to access this page.", "/farmer/login");
    }

    if (req.user.constructor.modelName !== "FarmerLogin") {
        return denyAccess(req, res, 403, "Access denied. Only Farmer accounts can access this page.", "/companies");
    }

    const incompleteRedirect = requireCompletedProfile(req, res, "/farmer/register/complete");
    if (incompleteRedirect) return incompleteRedirect;

    next();
};

module.exports.companyAuth = (req, res, next) => {
    if (!req.isAuthenticated() || !req.user) {
        return denyAccess(req, res, 401, "Please sign in with Google as a company to access this page.", "/company/login");
    }

    if (req.user.constructor.modelName !== "CompanyLogin") {
        return denyAccess(req, res, 403, "Access denied. Only Company accounts can access this page.", "/farmers");
    }

    const incompleteRedirect = requireCompletedProfile(req, res, "/company/register/complete");
    if (incompleteRedirect) return incompleteRedirect;

    next();
};

module.exports.isLoggedIn = (req, res, next) => {
    if (!req.isAuthenticated() || !req.user) {
        return denyAccess(req, res, 401, "You must be signed in with Google first!", "/login");
    }

    if (req.user.isProfileCompleted === false) {
        const completeUrl = req.user.constructor.modelName === "CompanyLogin"
            ? "/company/register/complete"
            : "/farmer/register/complete";
        const incompleteRedirect = requireCompletedProfile(req, res, completeUrl);
        if (incompleteRedirect) return incompleteRedirect;
    }

    next();
};
