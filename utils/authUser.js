const FarmerLogin = require("../models/farmerlogin");
const CompanyLogin = require("../models/companylogin");
const FarmerRegister = require("../models/FarmerRegister");
const CompanyRegistered = require("../models/CompanyRegistered");

function getUserRole(user) {
    return user && user.constructor && user.constructor.modelName === "CompanyLogin" ? "company" : "farmer";
}

function getDisplayName(user) {
    return user.companyName || user.name || user.email;
}

function getModelByName(modelName) {
    if (modelName === "FarmerLogin") {
        return FarmerLogin;
    }

    if (modelName === "CompanyLogin") {
        return CompanyLogin;
    }

    return null;
}

function getRegisterModelByRole(role) {
    return role === "company" ? CompanyRegistered : FarmerRegister;
}

async function findUserByAuthPrincipal(payload) {
    const Model = getModelByName(payload.model);

    if (!Model) {
        return null;
    }

    return Model.findById(payload.sub);
}

/**
 * Identifies unverified or abandoned OAuth/registration stubs so they do not
 * falsely block new registrations as "already registered".
 */
function isIncompleteAccount(user) {
    if (!user) {
        return false;
    }

    if (user.isVerified === false || user.isProfileCompleted === false) {
        return true;
    }

    if (user.mobileNumber === "PENDING") {
        return true;
    }

    if (!user.hash && !user.googleId) {
        return true;
    }

    return false;
}

async function syncRoleRegistration({ role, user, isCompleted = true, setRegisteredAt = false }) {
    const RegisterModel = getRegisterModelByRole(role);
    const normalizedEmail = String(user.email || "").toLowerCase().trim();
    const update = {
        email: normalizedEmail,
        userId: user._id,
        isCompleted: Boolean(isCompleted)
    };

    if (setRegisteredAt) {
        update.registeredAt = new Date();
    }

    return RegisterModel.findOneAndUpdate(
        { email: normalizedEmail },
        update,
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );
}

/**
 * Cleans up incomplete/unverified stubs and orphaned role registration entries,
 * returning the active farmer/company records for `normalizedEmail`.
 */
async function loadAndCleanRoleRecords(normalizedEmail) {
    let [farmer, company, farmerReg, companyReg] = await Promise.all([
        FarmerLogin.findOne({ email: normalizedEmail }).select("+hash"),
        CompanyLogin.findOne({ email: normalizedEmail }).select("+hash"),
        FarmerRegister.findOne({ email: normalizedEmail }),
        CompanyRegistered.findOne({ email: normalizedEmail })
    ]);

    if (farmer && isIncompleteAccount(farmer)) {
        await FarmerLogin.deleteOne({ _id: farmer._id });
        if (farmerReg && String(farmerReg.userId) === String(farmer._id)) {
            await FarmerRegister.deleteOne({ _id: farmerReg._id });
            farmerReg = null;
        }
        farmer = null;
    }

    if (company && isIncompleteAccount(company)) {
        await CompanyLogin.deleteOne({ _id: company._id });
        if (companyReg && String(companyReg.userId) === String(company._id)) {
            await CompanyRegistered.deleteOne({ _id: companyReg._id });
            companyReg = null;
        }
        company = null;
    }

    if (farmerReg && (farmerReg.isCompleted === false || !farmer)) {
        await FarmerRegister.deleteOne({ _id: farmerReg._id });
        farmerReg = null;
    }

    if (companyReg && (companyReg.isCompleted === false || !company)) {
        await CompanyRegistered.deleteOne({ _id: companyReg._id });
        companyReg = null;
    }

    return { farmer, company, farmerReg, companyReg };
}

/**
 * Checks whether an email can register for `targetRole` ("farmer" | "company"),
 * cleaning up any incomplete/unverified stubs or orphaned registration entries.
 */
async function resolveRegistrationAvailability({ email, targetRole = null }) {
    const normalizedEmail = String(email || "").toLowerCase().trim();
    const { farmer, company, farmerReg, companyReg } = await loadAndCleanRoleRecords(normalizedEmail);
    const hasFarmer = Boolean(farmer || farmerReg);
    const hasCompany = Boolean(company || companyReg);

    if (targetRole === "farmer") {
        if (hasFarmer) {
            return {
                available: false,
                message: "Email already registered as a Farmer. Please login.",
                redirectTo: "/farmer/login"
            };
        }
        if (hasCompany) {
            return {
                available: false,
                message: "Email already registered as a Company. You cannot register or login as a Farmer.",
                redirectTo: "/company/login"
            };
        }
    } else if (targetRole === "company") {
        if (hasCompany) {
            return {
                available: false,
                message: "Email already registered as a Company. Please login.",
                redirectTo: "/company/login"
            };
        }
        if (hasFarmer) {
            return {
                available: false,
                message: "Email already registered as a Farmer. You cannot register or login as a Company.",
                redirectTo: "/farmer/login"
            };
        }
    } else if (hasFarmer || hasCompany) {
        return {
            available: false,
            message: "Email already registered",
            redirectTo: "/register"
        };
    }

    return { available: true };
}

/**
 * Checks whether an email is blocked from logging in as `targetRole` because it is
 * already registered under the opposite role.
 */
async function findCrossRoleLoginConflict({ email, targetRole }) {
    const normalizedEmail = String(email || "").toLowerCase().trim();
    if (!normalizedEmail) {
        return null;
    }

    if (targetRole === "farmer") {
        const [company, companyReg] = await Promise.all([
            CompanyLogin.findOne({ email: normalizedEmail }),
            CompanyRegistered.findOne({ email: normalizedEmail })
        ]);
        if (company || companyReg) {
            return "This email is registered as a Company. You cannot login as a Farmer. Please use Company login.";
        }
    } else if (targetRole === "company") {
        const [farmer, farmerReg] = await Promise.all([
            FarmerLogin.findOne({ email: normalizedEmail }),
            FarmerRegister.findOne({ email: normalizedEmail })
        ]);
        if (farmer || farmerReg) {
            return "This email is registered as a Farmer. You cannot login as a Company. Please use Farmer login.";
        }
    }

    return null;
}

function saveSessionAndRedirect(req, res, redirectTo) {
    if (!req.session || typeof req.session.save !== "function") {
        return res.redirect(redirectTo);
    }

    return req.session.save((err) => {
        if (err) {
            console.error("Session save error before redirect:", err);
        }
        return res.redirect(redirectTo);
    });
}

module.exports = {
    findCrossRoleLoginConflict,
    findUserByAuthPrincipal,
    getDisplayName,
    getModelByName,
    getRegisterModelByRole,
    getUserRole,
    isIncompleteAccount,
    resolveRegistrationAvailability,
    saveSessionAndRedirect,
    syncRoleRegistration
};
