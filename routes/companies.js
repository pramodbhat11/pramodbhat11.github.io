const express = require("express");
const router = express.Router();
const CompanyListing = require("../models/CompanyListing");
const CompanyLogin = require("../models/companylogin");
const FarmersListing = require("../models/FarmersListing");
const FarmerLogin = require("../models/farmerlogin");
const { companyAuth, isLoggedIn } = require("../middleware");
const { requireCsrf } = require("../middleware/csrf");
const {
    saveSessionAndRedirect,
    syncRoleRegistration
} = require("../utils/authUser");
const { acquireSubmissionToken, issueSubmissionToken } = require("../utils/submissionGuard");

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ================= AUTH ROUTES =================

function redirectIfAuthenticatedCompanyFlow(req, res) {
    if (!req.isAuthenticated || !req.isAuthenticated() || !req.user) {
        return false;
    }
    const isCompany = req.user.constructor && req.user.constructor.modelName === "CompanyLogin";
    if (req.user.isProfileCompleted === false) {
        res.redirect(isCompany ? "/company/register/complete" : "/farmer/register/complete");
        return true;
    }
    res.redirect(isCompany ? "/companies" : "/farmers");
    return true;
}

function rejectPasswordAuth(req, res, redirectTo) {
    const message = "WasteToWealth uses Google OAuth only. Please continue with Google.";
    if (req.accepts("json") && !req.accepts("html")) {
        return res.status(410).json({ error: message });
    }
    req.flash("error", message);
    return saveSessionAndRedirect(req, res, redirectTo);
}

// Login Routes (Google OAuth only)
router.get("/company/login", (req, res) => {
    if (redirectIfAuthenticatedCompanyFlow(req, res)) return;
    res.render("companylogin1");
});

router.get("/company/login1", (req, res) => {
    res.redirect("/company/login");
});

router.post("/company/login", requireCsrf, (req, res) => {
    return rejectPasswordAuth(req, res, "/company/login");
});

router.post("/company/login1", requireCsrf, (req, res) => {
    return rejectPasswordAuth(req, res, "/company/login");
});

// Registration Routes (Google OAuth only)
router.get("/company/register", (req, res) => {
    if (redirectIfAuthenticatedCompanyFlow(req, res)) return;
    res.render("company-registration");
});

router.post("/company/register", requireCsrf, (req, res) => {
    return rejectPasswordAuth(req, res, "/company/register");
});

// Complete Google Profile (Company)
router.get("/company/register/complete", (req, res) => {
    if (!req.isAuthenticated() || !req.user || req.user.constructor.modelName !== "CompanyLogin") {
        return res.redirect("/company/login");
    }
    if (req.user.isProfileCompleted) {
        return res.redirect("/companies");
    }
    res.render("company-google-complete", { currentUser: req.user });
});

router.post("/company/register/complete", requireCsrf, async (req, res) => {
    try {
        if (!req.isAuthenticated() || !req.user || req.user.constructor.modelName !== "CompanyLogin") {
            return res.redirect("/company/login");
        }

        const { companyName, ownerName, contactNumber, address, industryType, companyDetails } = req.body;
        const resolvedCompanyName = typeof companyName === "string" && companyName.trim()
            ? companyName.trim()
            : (req.user.companyName || "");
        const resolvedContactPerson = typeof ownerName === "string" ? ownerName.trim() : "";
        const normalizedPhone = typeof contactNumber === "string" ? contactNumber.replace(/[\s\-()]/g, "").trim() : "";

        if (!resolvedCompanyName || !resolvedContactPerson ||
            !/^\+?\d{10,15}$/.test(normalizedPhone) ||
            typeof address !== "string" || !address.trim() ||
            typeof industryType !== "string" || !industryType.trim()) {
            req.flash("error", "Please fill in company name, contact person, a valid phone number (10-15 digits), business location, and industry type.");
            return saveSessionAndRedirect(req, res, "/company/register/complete");
        }

        const user = await CompanyLogin.findById(req.user._id);
        if (!user) {
            return res.redirect("/company/login");
        }

        user.companyName = resolvedCompanyName;
        user.ownerName = resolvedContactPerson;
        user.contactNumber = normalizedPhone;
        user.address = address.trim();
        user.industryType = industryType.trim();
        user.companyDetails = typeof companyDetails === "string" ? companyDetails.trim().slice(0, 500) : "";
        user.isVerified = true;
        user.isProfileCompleted = true;
        await user.save();

        await syncRoleRegistration({
            role: "company",
            user,
            isCompleted: true
        });

        req.flash("success", "Profile completed! Welcome to WasteToWealth.");
        return saveSessionAndRedirect(req, res, "/companies");
    } catch (error) {
        console.error("Profile completion error:", error);
        req.flash("error", "Error updating profile.");
        return saveSessionAndRedirect(req, res, "/company/register/complete");
    }
});

// ================= LISTING ROUTES =================

// Listings (All - requires login)
router.get("/companies/all", isLoggedIn, async (req, res) => {
    try {
        const { search } = req.query;
        let query = {};
        if (search && typeof search === "string") {
            query.wastetypeRequired = { $regex: escapeRegex(search), $options: "i" };
        }
        const listings = await CompanyListing.find(query);
        res.render("indexcompany", { allListings: listings, currentUser: req.user, search });
    } catch (err) {
        console.error("Error fetching company listings:", err);
        res.redirect("/");
    }
});

// Company listings (requires login)
router.get("/company/listings", isLoggedIn, async (req, res) => {
    try {
        const { search } = req.query;
        let query = {};
        if (search && typeof search === "string") {
            query.wastetypeRequired = { $regex: escapeRegex(search), $options: "i" };
        }
        const listings = await CompanyListing.find(query);
        let suggestedListings = [];
        if (listings.length === 0 && search) {
            suggestedListings = await CompanyListing.find({}).sort({ createdAt: -1 }).limit(3);
        }
        res.render("indexcompany", { allListings: listings, currentUser: req.user, search, suggestedListings });
    } catch (err) {
        console.error("Error fetching company listings:", err);
        res.redirect("/");
    }
});

// Restricted Listings (Logged in)
router.get("/companies", isLoggedIn, async (req, res) => {
    try {
        const { search } = req.query;
        let query = {};
        if (search && typeof search === "string") {
            query.wastetypeRequired = { $regex: escapeRegex(search), $options: "i" };
        }
        const listings = await CompanyListing.find(query);
        res.render("indexcompany", { allListings: listings, currentUser: req.user, search });
    } catch (err) {
        console.error("Error fetching company listings:", err);
        res.redirect("/");
    }
});

// New Listing Form
router.get("/companies/new", companyAuth, (req, res) => {
    const submissionToken = issueSubmissionToken(req, "company-listing");
    res.render("newcompanylisting", { currentUser: req.user, submissionToken });
});

// Create Listing
router.post("/companies", companyAuth, requireCsrf, async (req, res) => {
    const guard = acquireSubmissionToken(req, "company-listing", req.body._submissionToken);
    if (!guard.ok) {
        req.flash("success", "Your requirement has already been submitted.");
        return saveSessionAndRedirect(req, res, "/companies");
    }

    try {
        const { wastetypeRequired, requiredQuantity, offeredPrice, location, contactPhone, description } = req.body;

        const newListing = new CompanyListing({
            companyName: req.user.companyName || req.user.name,
            wastetypeRequired,
            requiredQuantity,
            offeredPrice,
            location,
            contactEmail: req.user.email,
            contactPhone: contactPhone || req.user.contactNumber,
            description
        });

        await newListing.save();
        req.flash("success", "Company listing created successfully!");
        return saveSessionAndRedirect(req, res, "/companies");
    } catch (error) {
        console.error("Error creating company listing:", error);
        req.flash("error", "Error creating listing.");
        return saveSessionAndRedirect(req, res, "/companies/new");
    } finally {
        guard.release();
    }
});

// Match Logic Route
router.get("/companies/match/:id", isLoggedIn, async (req, res) => {
    try {
        const currentListing = await CompanyListing.findById(req.params.id);

        if (!currentListing) {
            req.flash("error", "Listing not found");
            return res.redirect("/companies");
        }

        const safeWaste = escapeRegex(currentListing.wastetypeRequired);
        const safeLoc = escapeRegex(currentListing.location);

        const similarListings = await CompanyListing.find({
            _id: { $ne: currentListing._id },
            wastetypeRequired: { $regex: new RegExp(safeWaste, "i") },
            location: { $regex: new RegExp(safeLoc, "i") }
        }).limit(5);

        let finalSimilarListings = similarListings;
        if (similarListings.length === 0) {
            finalSimilarListings = await CompanyListing.find({
                _id: { $ne: currentListing._id },
                wastetypeRequired: { $regex: new RegExp(safeWaste, "i") }
            }).limit(5);
        }

        res.render("showcompany", {
            listing: currentListing,
            currentUser: req.user,
            similarListings: finalSimilarListings
        });
    } catch (err) {
        console.error("Error finding matching company listings:", err);
        req.flash("error", "Error finding matching listings");
        res.redirect("/companies");
    }
});

// Show Listing
router.get("/companies/:id", isLoggedIn, async (req, res) => {
    try {
        const listing = await CompanyListing.findById(req.params.id);

        if (!listing) {
            req.flash("error", "Listing not found");
            return res.redirect("/companies");
        }

        const safeWaste = escapeRegex(listing.wastetypeRequired);
        const safeLoc = escapeRegex(listing.location);

        const similarListings = await CompanyListing.find({
            _id: { $ne: listing._id },
            wastetypeRequired: { $regex: new RegExp(safeWaste, "i") },
            location: { $regex: new RegExp(safeLoc, "i") }
        }).limit(5);

        let finalSimilarListings = similarListings;
        if (similarListings.length === 0) {
            finalSimilarListings = await CompanyListing.find({
                _id: { $ne: listing._id },
                wastetypeRequired: { $regex: new RegExp(safeWaste, "i") }
            }).limit(5);
        }

        const matchingFarmers = await FarmersListing.find({
            wastetype: { $regex: new RegExp(safeWaste, "i") }
        }).sort({ quantity: -1 });

        let listingOwner = null;
        let connectionStatus = "none";
        let conversationId = null;

        if (listing.contactEmail) {
            listingOwner = await CompanyLogin.findOne({ email: listing.contactEmail.toLowerCase() });
        }

        if (req.user && listingOwner) {
            const Request = require("../models/Request");
            const existingRequest = await Request.findOne({
                senderId: req.user._id,
                receiverId: listingOwner._id,
                listingId: listing._id
            });

            if (existingRequest) {
                connectionStatus = existingRequest.status;
            }
        }

        res.render("showcompany", {
            listing: listing,
            currentUser: req.user,
            similarListings: finalSimilarListings,
            matchingFarmers: matchingFarmers,
            listingOwner,
            connectionStatus,
            conversationId,
            listingOwnerRole: "CompanyLogin"
        });
    } catch (err) {
        console.error("Error fetching company listing:", err);
        req.flash("error", "Error fetching company listing");
        res.redirect("/companies");
    }
});

// Edit Listing Form
router.get("/companies/:id/edit", companyAuth, async (req, res) => {
    const listing = await CompanyListing.findById(req.params.id);
    if (!listing) {
        req.flash("error", "Listing not found");
        return res.redirect("/companies");
    }
    if (listing.contactEmail !== req.user.email) {
        req.flash("error", "You can only edit your own listings");
        return res.status(403).redirect("/companies");
    }
    res.render("companyedit", { listing, currentUser: req.user });
});

// Update Listing
router.put("/companies/:id", companyAuth, requireCsrf, async (req, res) => {
    try {
        const existingListing = await CompanyListing.findById(req.params.id);
        if (!existingListing) {
            req.flash("error", "Listing not found");
            return res.redirect("/companies");
        }
        if (existingListing.contactEmail !== req.user.email) {
            req.flash("error", "You can only edit your own listings");
            return res.status(403).redirect("/companies");
        }

        const { wastetypeRequired, requiredQuantity, offeredPrice, location, contactPhone, description } = req.body;

        const updateData = {
            companyName: req.user.companyName || req.user.name,
            wastetypeRequired,
            requiredQuantity,
            offeredPrice,
            location,
            contactEmail: req.user.email,
            contactPhone: contactPhone || req.user.contactNumber,
            description
        };

        await CompanyListing.findByIdAndUpdate(req.params.id, updateData);
        req.flash("success", "Company listing updated successfully!");
        res.redirect("/companies");
    } catch (error) {
        console.error("Error updating company listing:", error);
        req.flash("error", "Error updating listing.");
        res.redirect(`/companies/${req.params.id}/edit`);
    }
});

// Delete Listing
router.delete("/companies/:id", companyAuth, requireCsrf, async (req, res) => {
    const listing = await CompanyListing.findById(req.params.id);
    if (!listing) {
        req.flash("error", "Listing not found");
        return res.redirect("/companies");
    }
    if (listing.contactEmail !== req.user.email) {
        req.flash("error", "You can only delete your own listings");
        return res.status(403).redirect("/companies");
    }

    await CompanyListing.findByIdAndDelete(req.params.id);
    req.flash("success", "Company listing deleted successfully!");
    res.redirect("/companies");
});

module.exports = router;
