const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const CompanyListing = require("../models/CompanyListing");
const CompanyLogin = require("../models/companylogin");
const FarmersListing = require("../models/FarmersListing");
const FarmerLogin = require("../models/farmerlogin");
const Request = require("../models/Request");
const { companyAuth, isLoggedIn } = require("../middleware");
const { requireCsrf } = require("../middleware/csrf");
const {
    saveSessionAndRedirect,
    syncRoleRegistration
} = require("../utils/authUser");
const { acquireSubmissionToken, issueSubmissionToken } = require("../utils/submissionGuard");
const { getVisibleContact } = require("../utils/profileMetrics");

const ALLOWED_COMPANY_STATUSES = new Set(["ACTIVE", "INACTIVE", "FULFILLED"]);
const ACTIVE_COMPANY_FILTER = {
    $or: [{ status: "ACTIVE" }, { status: { $exists: false } }]
};

function isCompanyListingOwner(listing, user) {
    if (!listing || !user) return false;
    if (listing.companyId && user._id && listing.companyId.toString() === user._id.toString()) {
        return true;
    }
    if (listing.contactEmail && user.email && listing.contactEmail.toLowerCase() === user.email.toLowerCase()) {
        return true;
    }
    return false;
}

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

async function renderMarketplaceCompanyListings(req, res) {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const locationFilter = typeof req.query.location === "string" ? req.query.location.trim() : "";
    const sortKey = typeof req.query.sort === "string" ? req.query.sort : "newest";
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(48, Math.max(6, parseInt(req.query.limit, 10) || 24));

    const andClauses = [
        { $or: [{ status: "ACTIVE" }, { status: { $exists: false } }] },
        { requiredQuantity: { $gt: 0 } }
    ];
    if (search) {
        const safeSearch = escapeRegex(search);
        andClauses.push({
            $or: [
                { wastetypeRequired: { $regex: safeSearch, $options: "i" } },
                { location: { $regex: safeSearch, $options: "i" } },
                { companyName: { $regex: safeSearch, $options: "i" } }
            ]
        });
    }
    if (locationFilter) {
        andClauses.push({ location: { $regex: escapeRegex(locationFilter), $options: "i" } });
    }

    const query = { $and: andClauses };
    const sortMap = {
        oldest: { createdAt: 1 },
        price_desc: { offeredPrice: -1, createdAt: -1 },
        qty_desc: { requiredQuantity: -1, createdAt: -1 },
        newest: { createdAt: -1 }
    };
    const sortObj = sortMap[sortKey] || sortMap.newest;

    const totalCount = await CompanyListing.countDocuments(query);
    const totalPages = Math.max(1, Math.ceil(totalCount / limit));
    const safePage = Math.min(page, totalPages);

    const listings = await CompanyListing.find(query)
        .sort(sortObj)
        .skip((safePage - 1) * limit)
        .limit(limit);

    return res.render("indexcompany", {
        allListings: listings,
        currentUser: req.user,
        search,
        locationFilter,
        sort: sortKey,
        page: safePage,
        totalPages,
        totalCount
    });
}

// Listings (All - requires login)
router.get("/companies/all", isLoggedIn, async (req, res) => {
    try {
        return await renderMarketplaceCompanyListings(req, res);
    } catch (err) {
        console.error("Error fetching company listings:", err);
        res.redirect("/");
    }
});

// Company listings (requires login)
router.get("/company/listings", isLoggedIn, async (req, res) => {
    try {
        return await renderMarketplaceCompanyListings(req, res);
    } catch (err) {
        console.error("Error fetching company listings:", err);
        res.redirect("/");
    }
});

// Restricted Listings (Logged in)
router.get("/companies", isLoggedIn, async (req, res) => {
    try {
        return await renderMarketplaceCompanyListings(req, res);
    } catch (err) {
        console.error("Error fetching company listings:", err);
        res.redirect("/");
    }
});

// Dedicated Company Requirements Management Page
router.get("/companies/my-requirements", companyAuth, async (req, res) => {
    try {
        const ownerEmail = String(req.user.email || "").toLowerCase();
        const allOwned = await CompanyListing.find({
            $or: [{ companyId: req.user._id }, { contactEmail: ownerEmail }]
        }).sort({ createdAt: -1 });

        const listingIds = allOwned.map((item) => item._id);
        const requests = listingIds.length
            ? await Request.find({ listingId: { $in: listingIds } }).select("listingId status")
            : [];

        const reqStatsMap = new Map();
        for (const r of requests) {
            const key = r.listingId.toString();
            const cur = reqStatsMap.get(key) || { total: 0, pending: 0 };
            cur.total += 1;
            if (r.status === "PENDING") cur.pending += 1;
            reqStatsMap.set(key, cur);
        }

        const counts = { ALL: allOwned.length, ACTIVE: 0, INACTIVE: 0, FULFILLED: 0 };
        const enriched = allOwned.map((doc) => {
            const status = doc.status && ALLOWED_COMPANY_STATUSES.has(doc.status) ? doc.status : "ACTIVE";
            counts[status] = (counts[status] || 0) + 1;
            const stats = reqStatsMap.get(doc._id.toString()) || { total: 0, pending: 0 };
            const obj = doc.toObject();
            obj.status = status;
            obj.requestCount = stats.total;
            obj.pendingRequestCount = stats.pending;
            return obj;
        });

        const statusFilter = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
        const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
        let filtered = enriched;

        if (statusFilter !== "ALL" && ALLOWED_COMPANY_STATUSES.has(statusFilter)) {
            filtered = filtered.filter((item) => item.status === statusFilter);
        }
        if (search) {
            const needle = search.toLowerCase();
            filtered = filtered.filter((item) =>
                String(item.wastetypeRequired || "").toLowerCase().includes(needle) ||
                String(item.location || "").toLowerCase().includes(needle)
            );
        }

        res.render("company-my-requirements", {
            currentUser: req.user,
            listings: filtered,
            counts,
            statusFilter,
            search
        });
    } catch (err) {
        console.error("Company my-requirements error:", err);
        req.flash("error", "Unable to load company requirements.");
        res.redirect("/dashboard");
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
        return saveSessionAndRedirect(req, res, "/companies/my-requirements");
    }

    try {
        const { wastetypeRequired, requiredQuantity, offeredPrice, location, contactPhone, description } = req.body;
        const safeWaste = typeof wastetypeRequired === "string" ? wastetypeRequired.trim().slice(0, 120) : "";
        const safeLocation = typeof location === "string" ? location.trim().slice(0, 200) : "";
        const parsedQty = Number(requiredQuantity);
        const hasPrice = offeredPrice !== undefined && offeredPrice !== null && String(offeredPrice).trim() !== "";
        const parsedPrice = hasPrice ? Number(offeredPrice) : undefined;
        const cleanPhone = typeof contactPhone === "string" && contactPhone.trim()
            ? contactPhone.replace(/[\s\-()]/g, "").trim()
            : String(req.user.contactNumber || "").replace(/[\s\-()]/g, "").trim();

        if (!safeWaste || !safeLocation || !Number.isFinite(parsedQty) || parsedQty <= 0 ||
            (hasPrice && (!Number.isFinite(parsedPrice) || parsedPrice < 0)) ||
            !/^\+?\d{10,15}$/.test(cleanPhone)) {
            guard.restore();
            req.flash("error", "Please provide valid waste type, required quantity (> 0), location, and a 10-15 digit phone number.");
            return saveSessionAndRedirect(req, res, "/companies/new");
        }

        const newListing = new CompanyListing({
            companyId: req.user._id,
            companyName: req.user.companyName || req.user.name,
            wastetypeRequired: safeWaste,
            requiredQuantity: parsedQty,
            offeredPrice: parsedPrice,
            location: safeLocation,
            contactEmail: String(req.user.email || "").toLowerCase(),
            contactPhone: cleanPhone,
            description: typeof description === "string" ? description.trim().slice(0, 1000) : "",
            status: "ACTIVE"
        });

        await newListing.save();
        req.flash("success", "Company requirement created successfully!");
        return saveSessionAndRedirect(req, res, "/companies/my-requirements");
    } catch (error) {
        console.error("Error creating company listing:", error);
        guard.restore();
        req.flash("error", "Error creating listing.");
        return saveSessionAndRedirect(req, res, "/companies/new");
    }
});

// Update Company Requirement Status
router.post("/companies/:id/status", companyAuth, requireCsrf, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            req.flash("error", "Requirement not found.");
            return res.redirect("/companies/my-requirements");
        }
        const listing = await CompanyListing.findById(req.params.id);
        if (!listing) {
            req.flash("error", "Requirement not found.");
            return res.redirect("/companies/my-requirements");
        }
        if (!isCompanyListingOwner(listing, req.user)) {
            req.flash("error", "You can only modify your own requirements.");
            return res.status(403).redirect("/companies/my-requirements");
        }
        const nextStatus = typeof req.body.status === "string" ? req.body.status.toUpperCase().trim() : "";
        if (!ALLOWED_COMPANY_STATUSES.has(nextStatus)) {
            req.flash("error", "Invalid requirement status.");
            return res.redirect("/companies/my-requirements");
        }
        listing.status = nextStatus;
        if (!listing.companyId) listing.companyId = req.user._id;
        await listing.save();
        req.flash("success", `Requirement marked as ${nextStatus.toLowerCase()}.`);
        return saveSessionAndRedirect(req, res, "/companies/my-requirements");
    } catch (err) {
        console.error("Company requirement status update error:", err);
        req.flash("error", "Unable to update requirement status.");
        return res.redirect("/companies/my-requirements");
    }
});

// Match Logic Route (reuses unified listing detail view)
router.get("/companies/match/:id", isLoggedIn, (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        req.flash("error", "Listing not found");
        return res.redirect("/companies");
    }
    return res.redirect(`/companies/${req.params.id}`);
});

// Show Listing
router.get("/companies/:id", isLoggedIn, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            req.flash("error", "Listing not found");
            return res.redirect("/companies");
        }

        const listing = await CompanyListing.findById(req.params.id);

        if (!listing) {
            req.flash("error", "Listing not found");
            return res.redirect("/companies");
        }

        const isOwner = Boolean(req.user && isCompanyListingOwner(listing, req.user));
        const safeWaste = escapeRegex(listing.wastetypeRequired);
        const safeLoc = escapeRegex(listing.location);

        const similarListings = await CompanyListing.find({
            _id: { $ne: listing._id },
            ...ACTIVE_COMPANY_FILTER,
            wastetypeRequired: { $regex: new RegExp(safeWaste, "i") },
            location: { $regex: new RegExp(safeLoc, "i") }
        }).limit(5);

        let finalSimilarListings = similarListings;
        if (similarListings.length === 0) {
            finalSimilarListings = await CompanyListing.find({
                _id: { $ne: listing._id },
                ...ACTIVE_COMPANY_FILTER,
                wastetypeRequired: { $regex: new RegExp(safeWaste, "i") }
            }).limit(5);
        }

        const matchingFarmers = await FarmersListing.find({
            $and: [
                { $or: [{ status: "ACTIVE" }, { status: { $exists: false } }] },
                { quantity: { $gt: 0 } },
                { wastetype: { $regex: new RegExp(safeWaste, "i") } }
            ]
        }).sort({ quantity: -1 });

        let listingOwner = null;
        let connectionStatus = "none";
        let conversationId = null;

        if (listing.companyId) {
            listingOwner = await CompanyLogin.findById(listing.companyId);
        }
        if (!listingOwner && listing.contactEmail) {
            listingOwner = await CompanyLogin.findOne({ email: listing.contactEmail.toLowerCase() });
        }

        if (req.user && listingOwner) {
            const existingRequest = await Request.findOne({
                senderId: req.user._id,
                receiverId: listingOwner._id,
                listingId: listing._id
            }).sort({ createdAt: -1 });

            if (existingRequest) {
                connectionStatus = existingRequest.status;
                conversationId = existingRequest._id;
            }
        }

        const hasAcceptedConnection = connectionStatus === "ACCEPTED";
        const visibleContact = getVisibleContact(
            listingOwner || { email: listing.contactEmail, contactNumber: listing.contactPhone },
            "CompanyLogin",
            { isOwner, hasAcceptedConnection }
        );

        res.render("showcompany", {
            listing,
            isOwner,
            visibleContact,
            currentUser: req.user,
            similarListings: finalSimilarListings,
            matchingFarmers,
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
    if (!mongoose.isValidObjectId(req.params.id)) {
        req.flash("error", "Listing not found");
        return res.redirect("/companies/my-requirements");
    }
    const listing = await CompanyListing.findById(req.params.id);
    if (!listing) {
        req.flash("error", "Listing not found");
        return res.redirect("/companies/my-requirements");
    }
    if (!isCompanyListingOwner(listing, req.user)) {
        req.flash("error", "You can only edit your own listings");
        return res.status(403).redirect("/companies");
    }
    res.render("companyedit", { listing, currentUser: req.user });
});

// Update Listing
router.put("/companies/:id", companyAuth, requireCsrf, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            req.flash("error", "Listing not found");
            return res.redirect("/companies/my-requirements");
        }
        const existingListing = await CompanyListing.findById(req.params.id);
        if (!existingListing) {
            req.flash("error", "Listing not found");
            return res.redirect("/companies/my-requirements");
        }
        if (!isCompanyListingOwner(existingListing, req.user)) {
            req.flash("error", "You can only edit your own listings");
            return res.status(403).redirect("/companies");
        }

        const { wastetypeRequired, requiredQuantity, offeredPrice, location, contactPhone, description, status } = req.body;
        const safeWaste = typeof wastetypeRequired === "string" ? wastetypeRequired.trim().slice(0, 120) : "";
        const safeLocation = typeof location === "string" ? location.trim().slice(0, 200) : "";
        const parsedQty = Number(requiredQuantity);
        const hasPrice = offeredPrice !== undefined && offeredPrice !== null && String(offeredPrice).trim() !== "";
        const parsedPrice = hasPrice ? Number(offeredPrice) : undefined;
        const cleanPhone = typeof contactPhone === "string" && contactPhone.trim()
            ? contactPhone.replace(/[\s\-()]/g, "").trim()
            : String(existingListing.contactPhone || req.user.contactNumber || "").replace(/[\s\-()]/g, "").trim();

        if (!safeWaste || !safeLocation || !Number.isFinite(parsedQty) || parsedQty <= 0 ||
            (hasPrice && (!Number.isFinite(parsedPrice) || parsedPrice < 0)) ||
            !/^\+?\d{10,15}$/.test(cleanPhone)) {
            req.flash("error", "Please provide valid waste type, required quantity (> 0), location, and phone number.");
            return res.redirect(`/companies/${req.params.id}/edit`);
        }

        const nextStatus = typeof status === "string" && ALLOWED_COMPANY_STATUSES.has(status.toUpperCase())
            ? status.toUpperCase()
            : (existingListing.status || "ACTIVE");

        const updateData = {
            companyId: existingListing.companyId || req.user._id,
            companyName: req.user.companyName || req.user.name,
            wastetypeRequired: safeWaste,
            requiredQuantity: parsedQty,
            offeredPrice: parsedPrice,
            location: safeLocation,
            contactEmail: String(req.user.email || "").toLowerCase(),
            contactPhone: cleanPhone,
            description: typeof description === "string" ? description.trim().slice(0, 1000) : "",
            status: nextStatus
        };

        await CompanyListing.findByIdAndUpdate(req.params.id, updateData, { runValidators: true });
        req.flash("success", "Company requirement updated successfully!");
        res.redirect("/companies/my-requirements");
    } catch (error) {
        console.error("Error updating company listing:", error);
        req.flash("error", "Error updating listing.");
        res.redirect(`/companies/${req.params.id}/edit`);
    }
});

// Delete Listing
router.delete("/companies/:id", companyAuth, requireCsrf, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        req.flash("error", "Listing not found");
        return res.redirect("/companies/my-requirements");
    }
    const listing = await CompanyListing.findById(req.params.id);
    if (!listing) {
        req.flash("error", "Listing not found");
        return res.redirect("/companies/my-requirements");
    }
    if (!isCompanyListingOwner(listing, req.user)) {
        req.flash("error", "You can only delete your own listings");
        return res.status(403).redirect("/companies");
    }

    await CompanyListing.findByIdAndDelete(req.params.id);
    req.flash("success", "Company requirement deleted successfully!");
    res.redirect("/companies/my-requirements");
});

module.exports = router;
