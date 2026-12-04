const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const FarmersListing = require("../models/FarmersListing");
const FarmerLogin = require("../models/farmerlogin");
const CompanyListing = require("../models/CompanyListing");
const CompanyLogin = require("../models/companylogin");
const Request = require("../models/Request");
const { farmerAuth, isLoggedIn } = require("../middleware");
const imagekit = require("../utils/imagekit");

const { requireCsrf } = require("../middleware/csrf");
const {
    saveSessionAndRedirect,
    syncRoleRegistration
} = require("../utils/authUser");
const { acquireSubmissionToken, issueSubmissionToken } = require("../utils/submissionGuard");
const { createImageUpload, runMulterMiddleware } = require("../utils/uploadMiddleware");
const {
    MAX_LISTING_IMAGES,
    finalizeGalleryImages,
    getCoverImageUrl,
    normalizeListingImages,
    resolveEditImagePlan
} = require("../utils/listingImages");
const { getVisibleContact } = require("../utils/profileMetrics");

const upload = createImageUpload({ maxFiles: MAX_LISTING_IMAGES });
const listingUploadMiddleware = upload.fields([
    { name: "images", maxCount: MAX_LISTING_IMAGES },
    { name: "image", maxCount: MAX_LISTING_IMAGES }
]);
const ALLOWED_LISTING_STATUSES = new Set(["ACTIVE", "PENDING", "RESERVED", "SOLD", "INACTIVE"]);

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractUploadedFiles(req) {
    if (Array.isArray(req.files)) return req.files;
    if (req.files && typeof req.files === "object") {
        const multi = Array.isArray(req.files.images) ? req.files.images : [];
        const single = Array.isArray(req.files.image) ? req.files.image : [];
        return [...multi, ...single];
    }
    return req.file ? [req.file] : [];
}

function isListingOwner(listing, user) {
    if (!listing || !user) return false;
    if (listing.farmerId && user._id && listing.farmerId.toString() === user._id.toString()) {
        return true;
    }
    if (listing.email && user.email && listing.email.toLowerCase() === user.email.toLowerCase()) {
        return true;
    }
    return false;
}

function wantsJsonResponse(req) {
    return Boolean(
        req.xhr ||
        req.headers["x-requested-with"] === "XMLHttpRequest" ||
        (req.accepts("json") && !req.accepts("html"))
    );
}

function denyListingOwnership(req, res, message, redirectTo = "/farmers") {
    if (wantsJsonResponse(req)) {
        return res.status(403).json({ success: false, error: message });
    }
    req.flash("error", message);
    return res.redirect(redirectTo);
}

function sendCreateError(req, res, guard, message, redirectTo = "/farmers/new", status = 400) {
    if (guard && typeof guard.restore === "function") {
        guard.restore();
    } else if (guard && typeof guard.release === "function") {
        guard.release();
    }
    if (wantsJsonResponse(req)) {
        return res.status(status).json({ success: false, error: message });
    }
    req.flash("error", message);
    return saveSessionAndRedirect(req, res, redirectTo);
}

async function cleanupUploadedFiles(uploadedRecords) {
    for (const item of uploadedRecords) {
        if (item && item.fileId) {
            await imagekit.safeDeleteFile(item.fileId, item.url);
        }
    }
}

// ================= AUTH ROUTES =================

function redirectIfAuthenticatedFarmerFlow(req, res) {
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
router.get("/farmer/login", (req, res) => {
    if (redirectIfAuthenticatedFarmerFlow(req, res)) return;
    res.render("farmerlogin");
});

router.post("/farmer/login", requireCsrf, (req, res) => {
    return rejectPasswordAuth(req, res, "/farmer/login");
});

// Registration Routes (Google OAuth only)
router.get("/farmer/register", (req, res) => {
    if (redirectIfAuthenticatedFarmerFlow(req, res)) return;
    res.render("farmer-registration");
});

router.post("/farmer/register", requireCsrf, (req, res) => {
    return rejectPasswordAuth(req, res, "/farmer/register");
});

// Complete Google Profile (Farmer)
router.get("/farmer/register/complete", (req, res) => {
    if (!req.isAuthenticated() || !req.user || req.user.constructor.modelName !== "FarmerLogin") {
        return res.redirect("/farmer/login");
    }
    if (req.user.isProfileCompleted) {
        return res.redirect("/farmers");
    }
    res.render("farmer-google-complete", { currentUser: req.user });
});

router.post("/farmer/register/complete", requireCsrf, async (req, res) => {
    try {
        if (!req.isAuthenticated() || !req.user || req.user.constructor.modelName !== "FarmerLogin") {
            return res.redirect("/farmer/login");
        }

        const { name, mobileNumber, location, village, farmDetails } = req.body;
        const resolvedName = typeof name === "string" ? name.trim() : (req.user.name || "");
        const resolvedLocation = typeof location === "string" && location.trim()
            ? location.trim()
            : (typeof village === "string" ? village.trim() : "");
        const normalizedPhone = typeof mobileNumber === "string" ? mobileNumber.replace(/[\s\-()]/g, "").trim() : "";

        if (!resolvedName || !/^\+?\d{10,15}$/.test(normalizedPhone) || !resolvedLocation) {
            req.flash("error", "Please enter your name, a valid phone number (10-15 digits), and your location.");
            return saveSessionAndRedirect(req, res, "/farmer/register/complete");
        }

        const user = await FarmerLogin.findById(req.user._id);
        if (!user) {
            return res.redirect("/farmer/login");
        }

        user.name = resolvedName;
        user.mobileNumber = normalizedPhone;
        user.location = resolvedLocation;
        user.village = resolvedLocation;
        user.farmDetails = typeof farmDetails === "string" ? farmDetails.trim().slice(0, 500) : "";
        user.isVerified = true;
        user.isProfileCompleted = true;
        await user.save();

        await syncRoleRegistration({
            role: "farmer",
            user,
            isCompleted: true
        });

        req.flash("success", "Profile completed! Welcome to WasteToWealth.");
        return saveSessionAndRedirect(req, res, "/farmers");
    } catch (error) {
        console.error("Profile completion error:", error);
        req.flash("error", "Error updating profile.");
        res.redirect("/farmer/register/complete");
    }
});

// Legacy profile completion redirect
router.get("/farmer/verify-complete", (req, res) => {
    if (!req.isAuthenticated()) return res.redirect("/farmer/login");
    if (req.user.isProfileCompleted) return res.redirect("/farmers");
    return res.redirect("/farmer/register/complete");
});

router.post("/farmer/verify-complete", requireCsrf, (req, res) => {
    if (!req.isAuthenticated()) return res.redirect("/farmer/login");
    if (req.user.isProfileCompleted) return res.redirect("/farmers");
    return res.redirect("/farmer/register/complete");
});

// ================= LISTING ROUTES =================

const ACTIVE_MARKETPLACE_FILTER = {
    $and: [
        { $or: [{ status: "ACTIVE" }, { status: { $exists: false } }] },
        { quantity: { $gt: 0 } }
    ]
};

async function renderMarketplaceFarmerListings(req, res, { includeSuggestions = false } = {}) {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const locationFilter = typeof req.query.location === "string" ? req.query.location.trim() : "";
    const sortKey = typeof req.query.sort === "string" ? req.query.sort : "newest";
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(48, Math.max(6, parseInt(req.query.limit, 10) || 24));

    const andClauses = [
        { $or: [{ status: "ACTIVE" }, { status: { $exists: false } }] },
        { quantity: { $gt: 0 } }
    ];
    if (search) {
        const safeSearch = escapeRegex(search);
        andClauses.push({
            $or: [
                { wastetype: { $regex: safeSearch, $options: "i" } },
                { location: { $regex: safeSearch, $options: "i" } },
                { farmerName: { $regex: safeSearch, $options: "i" } }
            ]
        });
    }
    if (locationFilter) {
        andClauses.push({ location: { $regex: escapeRegex(locationFilter), $options: "i" } });
    }

    const query = { $and: andClauses };
    const sortMap = {
        oldest: { createdAt: 1 },
        price_asc: { price: 1, createdAt: -1 },
        price_desc: { price: -1, createdAt: -1 },
        qty_desc: { quantity: -1, createdAt: -1 },
        newest: { createdAt: -1 }
    };
    const sortObj = sortMap[sortKey] || sortMap.newest;

    const totalCount = await FarmersListing.countDocuments(query);
    const totalPages = Math.max(1, Math.ceil(totalCount / limit));
    const safePage = Math.min(page, totalPages);

    const listings = await FarmersListing.find(query)
        .sort(sortObj)
        .skip((safePage - 1) * limit)
        .limit(limit);

    let suggestedListings = [];
    if (includeSuggestions && listings.length === 0 && (search || locationFilter)) {
        suggestedListings = await FarmersListing.find(ACTIVE_MARKETPLACE_FILTER).sort({ createdAt: -1 }).limit(3);
    }

    return res.render("index", {
        allListings: listings,
        currentUser: req.user,
        search,
        locationFilter,
        sort: sortKey,
        page: safePage,
        totalPages,
        totalCount,
        suggestedListings
    });
}

// Listings (All - requires login)
router.get("/farmers/all", isLoggedIn, async (req, res) => {
    try {
        return await renderMarketplaceFarmerListings(req, res);
    } catch (err) {
        console.error("Error fetching farmer listings:", err);
        res.redirect("/");
    }
});

// Farmer listings (requires login)
router.get("/farmer/listings", isLoggedIn, async (req, res) => {
    try {
        return await renderMarketplaceFarmerListings(req, res, { includeSuggestions: true });
    } catch (err) {
        console.error("Error fetching farmer listings:", err);
        res.redirect("/");
    }
});

// Restricted Listings (Logged in)
router.get("/farmers", isLoggedIn, async (req, res) => {
    try {
        return await renderMarketplaceFarmerListings(req, res, { includeSuggestions: true });
    } catch (err) {
        console.error("Error fetching farmer listings:", err);
        res.redirect("/");
    }
});

// Dedicated My Listings Page (Farmer)
router.get("/farmers/my-listings", farmerAuth, async (req, res) => {
    try {
        const ownerEmail = String(req.user.email || "").toLowerCase();
        const allOwned = await FarmersListing.find({
            $or: [{ farmerId: req.user._id }, { email: ownerEmail }]
        }).sort({ createdAt: -1 });

        const listingIds = allOwned.map((item) => item._id);
        const requests = listingIds.length
            ? await Request.find({ listingId: { $in: listingIds } }).select("listingId status")
            : [];

        const requestStatsMap = new Map();
        for (const r of requests) {
            const key = r.listingId.toString();
            const current = requestStatsMap.get(key) || { total: 0, pending: 0 };
            current.total += 1;
            if (r.status === "PENDING") current.pending += 1;
            requestStatsMap.set(key, current);
        }

        const counts = {
            ALL: allOwned.length,
            ACTIVE: 0,
            PENDING: 0,
            RESERVED: 0,
            SOLD: 0,
            INACTIVE: 0
        };

        const enriched = allOwned.map((doc) => {
            const normalizedStatus = doc.status && ALLOWED_LISTING_STATUSES.has(doc.status) ? doc.status : "ACTIVE";
            counts[normalizedStatus] = (counts[normalizedStatus] || 0) + 1;
            const stats = requestStatsMap.get(doc._id.toString()) || { total: 0, pending: 0 };
            const obj = doc.toObject();
            obj.status = normalizedStatus;
            obj.coverUrl = getCoverImageUrl(doc);
            obj.imageCount = normalizeListingImages(doc).length;
            obj.totalValue = (Number(doc.price) || 0) * (Number(doc.quantity) || 0);
            obj.requestCount = stats.total;
            obj.pendingRequestCount = stats.pending;
            return obj;
        });

        const statusFilter = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
        const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
        const sort = typeof req.query.sort === "string" ? req.query.sort : "newest";

        let filtered = enriched;
        if (statusFilter !== "ALL" && ALLOWED_LISTING_STATUSES.has(statusFilter)) {
            filtered = filtered.filter((item) => item.status === statusFilter);
        }
        if (search) {
            const needle = search.toLowerCase();
            filtered = filtered.filter((item) =>
                String(item.wastetype || "").toLowerCase().includes(needle) ||
                String(item.location || "").toLowerCase().includes(needle) ||
                String(item.description || "").toLowerCase().includes(needle)
            );
        }

        const sorters = {
            oldest: (a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0),
            price_asc: (a, b) => (Number(a.price) || 0) - (Number(b.price) || 0),
            price_desc: (a, b) => (Number(b.price) || 0) - (Number(a.price) || 0),
            qty_desc: (a, b) => (Number(b.quantity) || 0) - (Number(a.quantity) || 0),
            value_desc: (a, b) => (Number(b.totalValue) || 0) - (Number(a.totalValue) || 0),
            newest: (a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)
        };
        filtered.sort(sorters[sort] || sorters.newest);

        res.render("farmer-my-listings", {
            currentUser: req.user,
            listings: filtered,
            counts,
            statusFilter,
            search,
            sort
        });
    } catch (err) {
        console.error("Error loading farmer my-listings:", err);
        req.flash("error", "Unable to load your listings.");
        res.redirect("/dashboard");
    }
});

// New Listing Form
router.get("/farmers/new", farmerAuth, (req, res) => {
    const submissionToken = issueSubmissionToken(req, "farmer-listing");
    res.render("newlisting", {
        currentUser: req.user,
        submissionToken,
        maxImages: MAX_LISTING_IMAGES
    });
});

// Create Listing (up to 5 images, backward compatible with single-image field)
router.post(
    "/farmers",
    farmerAuth,
    runMulterMiddleware(listingUploadMiddleware, "/farmers/new"),
    requireCsrf,
    async (req, res) => {
        const guard = acquireSubmissionToken(req, "farmer-listing", req.body._submissionToken);
        if (!guard.ok) {
            if (wantsJsonResponse(req)) {
                return res.status(409).json({ success: false, error: "Your listing has already been submitted." });
            }
            req.flash("success", "Your listing has already been submitted.");
            return saveSessionAndRedirect(req, res, "/farmers/my-listings");
        }

        const uploadedRecords = [];
        let released = false;

        try {
            const { wastetype, quantity, price, location, description, farmerName, contactPhone, coverIndex } = req.body;
            const files = extractUploadedFiles(req);

            if (files.length === 0) {
                released = true;
                return sendCreateError(req, res, guard, "Please upload at least 1 image (up to 5 allowed).");
            }
            if (files.length > MAX_LISTING_IMAGES) {
                released = true;
                return sendCreateError(req, res, guard, `A maximum of ${MAX_LISTING_IMAGES} images is allowed.`);
            }

            const finalFarmerName = (typeof farmerName === "string" && farmerName.trim()) ? farmerName.trim() : req.user.name;
            const finalContactPhone = (typeof contactPhone === "string" && contactPhone.trim()) ? contactPhone.trim() : req.user.mobileNumber;
            const finalEmail = String(req.user.email || "").toLowerCase();
            const safeWaste = typeof wastetype === "string" ? wastetype.trim() : "";
            const safeLocation = typeof location === "string" ? location.trim() : "";
            const parsedQty = Number(quantity);
            const parsedPrice = Number(price);

            if (!finalFarmerName || !finalContactPhone || !safeWaste || !safeLocation || !Number.isFinite(parsedQty) || parsedQty <= 0 || !Number.isFinite(parsedPrice) || parsedPrice < 0) {
                released = true;
                return sendCreateError(req, res, guard, "Please enter valid waste type, quantity, price, and location.");
            }

            for (const file of files) {
                if (!imagekit.validateImageMagic(file.buffer, file.mimetype)) {
                    released = true;
                    return sendCreateError(req, res, guard, "Invalid image file detected. Only JPG, JPEG, PNG, and WEBP images are allowed.");
                }
            }

            for (const file of files) {
                const uploaded = await imagekit.uploadImageBuffer(file, {
                    folder: "/wastetowealth/farmers/",
                    prefix: "farmer"
                });
                uploadedRecords.push(uploaded);
            }

            const preferredCover = Number.isInteger(Number(coverIndex))
                ? Math.max(0, Math.min(uploadedRecords.length - 1, Number(coverIndex)))
                : 0;

            const finalized = finalizeGalleryImages(
                uploadedRecords.map((item, idx) => ({
                    ...item,
                    isCover: idx === preferredCover
                }))
            );

            const newListing = new FarmersListing({
                farmerId: req.user._id,
                farmerName: finalFarmerName,
                wastetype: safeWaste,
                quantity: parsedQty,
                price: parsedPrice,
                location: safeLocation,
                description: typeof description === "string" ? description.trim().slice(0, 2000) : "",
                contactPhone: finalContactPhone,
                email: finalEmail,
                image: finalized.coverImage,
                coverImage: finalized.coverImage,
                images: finalized.images,
                status: "ACTIVE"
            });

            await newListing.save();

            if (wantsJsonResponse(req)) {
                return res.json({
                    success: true,
                    listingId: newListing._id,
                    redirectUrl: "/farmers/my-listings",
                    message: "Listing created successfully!"
                });
            }

            req.flash("success", "Listing created successfully!");
            return saveSessionAndRedirect(req, res, "/farmers/my-listings");
        } catch (error) {
            console.error("Error creating listing:", error);
            await cleanupUploadedFiles(uploadedRecords);
            if (!released) {
                released = true;
                return sendCreateError(
                    req,
                    res,
                    guard,
                    error && error.message && error.status === 400 ? error.message : "Error uploading images or creating listing.",
                    "/farmers/new",
                    error && error.status ? error.status : 500
                );
            }
        } finally {
            if (!released) {
                guard.release();
            }
        }
    }
);

// Match Logic Route (reuses unified listing detail view)
router.get("/farmers/match/:id", isLoggedIn, (req, res) => {
    return res.redirect(`/farmers/${req.params.id}`);
});

// Show Listing
router.get("/farmers/:id", isLoggedIn, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            req.flash("error", "Listing not found");
            return res.redirect("/farmers");
        }

        const listing = await FarmersListing.findById(req.params.id);

        if (!listing) {
            req.flash("error", "Listing not found");
            return res.redirect("/farmers");
        }

        const isOwner = Boolean(req.user && isListingOwner(listing, req.user));
        const listingStatus = listing.status && ALLOWED_LISTING_STATUSES.has(listing.status) ? listing.status : "ACTIVE";

        const safeWaste = escapeRegex(listing.wastetype);
        const safeLoc = escapeRegex(listing.location);

        const similarListings = await FarmersListing.find({
            _id: { $ne: listing._id },
            ...ACTIVE_MARKETPLACE_FILTER,
            wastetype: { $regex: new RegExp(safeWaste, "i") },
            location: { $regex: new RegExp(safeLoc, "i") }
        }).limit(5);

        let finalSimilarListings = similarListings;
        if (similarListings.length === 0) {
            finalSimilarListings = await FarmersListing.find({
                _id: { $ne: listing._id },
                ...ACTIVE_MARKETPLACE_FILTER,
                wastetype: { $regex: new RegExp(safeWaste, "i") }
            }).limit(5);
        }

        const matchingCompanies = await CompanyListing.find({
            wastetypeRequired: { $regex: new RegExp(safeWaste, "i") }
        }).sort({ requiredQuantity: -1 });

        let listingOwner = null;
        if (listing.farmerId) {
            listingOwner = await FarmerLogin.findById(listing.farmerId);
        }
        if (!listingOwner && listing.email) {
            listingOwner = await FarmerLogin.findOne({ email: listing.email.toLowerCase() });
        }

        let connectionStatus = "none";
        let existingRequest = null;

        if (req.user && listingOwner) {
            existingRequest = await Request.findOne({
                senderId: req.user._id,
                receiverId: listingOwner._id,
                listingId: listing._id
            }).sort({ createdAt: -1 });

            if (existingRequest) {
                connectionStatus = existingRequest.status;
            }
        }

        const hasAcceptedConnection = connectionStatus === "ACCEPTED";
        const visibleContact = getVisibleContact(
            listingOwner || { email: listing.email, mobileNumber: listing.contactPhone },
            "FarmerLogin",
            { isOwner, hasAcceptedConnection }
        );

        const galleryImages = normalizeListingImages(listing);
        const coverImage = getCoverImageUrl(listing);

        res.render("show", {
            listing,
            listingStatus,
            galleryImages,
            coverImage,
            isOwner,
            visibleContact,
            existingRequest,
            currentUser: req.user,
            similarListings: finalSimilarListings,
            matchingCompanies,
            listingOwner,
            connectionStatus,
            conversationId: existingRequest ? existingRequest._id : null,
            listingOwnerRole: "FarmerLogin"
        });
    } catch (err) {
        console.error("Error fetching listing:", err);
        req.flash("error", "Error fetching listing");
        res.redirect("/farmers");
    }
});

// Update Listing Status (Owner only)
router.post("/farmers/:id/status", farmerAuth, requireCsrf, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            req.flash("error", "Listing not found");
            return res.redirect("/farmers/my-listings");
        }

        const listing = await FarmersListing.findById(req.params.id);
        if (!listing) {
            req.flash("error", "Listing not found");
            return res.redirect("/farmers/my-listings");
        }

        if (!isListingOwner(listing, req.user)) {
            if (wantsJsonResponse(req)) {
                return res.status(403).json({ success: false, error: "You can only modify your own listings." });
            }
            req.flash("error", "You can only modify your own listings.");
            return res.status(403).redirect("/farmers/my-listings");
        }

        const nextStatus = typeof req.body.status === "string" ? req.body.status.toUpperCase().trim() : "";
        if (!ALLOWED_LISTING_STATUSES.has(nextStatus)) {
            if (wantsJsonResponse(req)) {
                return res.status(400).json({ success: false, error: "Invalid listing status." });
            }
            req.flash("error", "Invalid listing status.");
            return res.redirect("/farmers/my-listings");
        }

        listing.status = nextStatus;
        if (!listing.farmerId) {
            listing.farmerId = req.user._id;
        }
        await listing.save();

        if (wantsJsonResponse(req)) {
            return res.json({ success: true, status: listing.status });
        }
        req.flash("success", `Listing marked as ${nextStatus.toLowerCase()}.`);
        return saveSessionAndRedirect(req, res, "/farmers/my-listings");
    } catch (err) {
        console.error("Listing status update error:", err);
        req.flash("error", "Unable to update listing status.");
        return res.redirect("/farmers/my-listings");
    }
});

// View Purchase Requests for a Listing (Owner only)
router.get("/farmers/:id/requests", farmerAuth, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            req.flash("error", "Listing not found");
            return res.redirect("/farmers/my-listings");
        }

        const listing = await FarmersListing.findById(req.params.id);
        if (!listing) {
            req.flash("error", "Listing not found");
            return res.redirect("/farmers/my-listings");
        }

        if (!isListingOwner(listing, req.user)) {
            return denyListingOwnership(req, res, "You can only view requests for your own listings.", "/farmers/my-listings");
        }

        const requests = await Request.find({ listingId: listing._id })
            .populate("senderId")
            .sort({ createdAt: -1 });

        res.render("listing-requests", {
            currentUser: req.user,
            listing,
            coverImage: getCoverImageUrl(listing),
            requests
        });
    } catch (err) {
        console.error("Listing requests error:", err);
        req.flash("error", "Unable to load purchase requests.");
        res.redirect("/farmers/my-listings");
    }
});

// Edit Listing Form
router.get("/farmers/:id/edit", farmerAuth, async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        req.flash("error", "Listing not found");
        return res.redirect("/farmers/my-listings");
    }
    const listing = await FarmersListing.findById(req.params.id);
    if (!listing) {
        req.flash("error", "Listing not found");
        return res.redirect("/farmers/my-listings");
    }
    if (!isListingOwner(listing, req.user)) {
        return denyListingOwnership(req, res, "You can only edit your own listings", "/farmers");
    }

    const galleryImages = normalizeListingImages(listing);
    res.render("edit", {
        listing,
        galleryImages,
        maxImages: MAX_LISTING_IMAGES,
        currentUser: req.user
    });
});

// Update Listing (supports preserving/removing/reordering existing images + adding new ones up to 5)
router.put(
    "/farmers/:id",
    farmerAuth,
    runMulterMiddleware(listingUploadMiddleware, (req) => `/farmers/${req.params.id}/edit`),
    requireCsrf,
    async (req, res) => {
        const uploadedRecords = [];
        try {
            if (!mongoose.isValidObjectId(req.params.id)) {
                return res.status(404).redirect("/farmers/my-listings");
            }

            const existingListing = await FarmersListing.findById(req.params.id);
            if (!existingListing) {
                if (wantsJsonResponse(req)) {
                    return res.status(404).json({ success: false, error: "Listing not found" });
                }
                req.flash("error", "Listing not found");
                return res.redirect("/farmers/my-listings");
            }

            if (!isListingOwner(existingListing, req.user)) {
                if (wantsJsonResponse(req)) {
                    return res.status(403).json({ success: false, error: "You can only edit your own listings" });
                }
                req.flash("error", "You can only edit your own listings");
                return res.status(403).redirect("/farmers");
            }

            const { wastetype, quantity, price, location, description, status, farmerName, contactPhone, imageManifest } = req.body;
            const files = extractUploadedFiles(req);

            const finalFarmerName = (typeof farmerName === "string" && farmerName.trim()) ? farmerName.trim() : req.user.name;
            const finalContactPhone = (typeof contactPhone === "string" && contactPhone.trim()) ? contactPhone.trim() : req.user.mobileNumber;
            const safeWaste = typeof wastetype === "string" ? wastetype.trim() : "";
            const safeLocation = typeof location === "string" ? location.trim() : "";
            const parsedQty = Number(quantity);
            const parsedPrice = Number(price);

            if (!finalFarmerName || !finalContactPhone || !safeWaste || !safeLocation || !Number.isFinite(parsedQty) || parsedQty <= 0 || !Number.isFinite(parsedPrice) || parsedPrice < 0) {
                const msg = "Please enter valid farmer name, phone, waste type, quantity, price, and location.";
                if (wantsJsonResponse(req)) return res.status(400).json({ success: false, error: msg });
                req.flash("error", msg);
                return res.redirect(`/farmers/${req.params.id}/edit`);
            }

            for (const file of files) {
                if (!imagekit.validateImageMagic(file.buffer, file.mimetype)) {
                    const msg = "Invalid image file detected. Only JPG, JPEG, PNG, and WEBP images are allowed.";
                    if (wantsJsonResponse(req)) return res.status(400).json({ success: false, error: msg });
                    req.flash("error", msg);
                    return res.redirect(`/farmers/${req.params.id}/edit`);
                }
            }

            const existingImages = normalizeListingImages(existingListing);
            const plan = resolveEditImagePlan({
                existingImages,
                imageManifestRaw: imageManifest,
                uploadedCount: files.length
            });

            for (const file of files) {
                const uploaded = await imagekit.uploadImageBuffer(file, {
                    folder: "/wastetowealth/farmers/",
                    prefix: "farmer"
                });
                uploadedRecords.push(uploaded);
            }

            const orderedItems = plan.items.map((item) => {
                if (item.kind === "existing") {
                    return {
                        ...item.existing,
                        isCover: item.isCover
                    };
                }
                const uploaded = uploadedRecords[item.fileIndex];
                return {
                    ...uploaded,
                    isCover: item.isCover
                };
            });

            const finalized = finalizeGalleryImages(orderedItems);
            const nextStatus = typeof status === "string" && ALLOWED_LISTING_STATUSES.has(status.toUpperCase())
                ? status.toUpperCase()
                : (existingListing.status || "ACTIVE");

            const updateData = {
                farmerId: existingListing.farmerId || req.user._id,
                farmerName: finalFarmerName,
                wastetype: safeWaste,
                quantity: parsedQty,
                price: parsedPrice,
                location: safeLocation,
                description: typeof description === "string" ? description.trim().slice(0, 2000) : (existingListing.description || ""),
                contactPhone: finalContactPhone,
                email: String(req.user.email || "").toLowerCase(),
                image: finalized.coverImage,
                coverImage: finalized.coverImage,
                images: finalized.images,
                status: nextStatus
            };

            await FarmersListing.findByIdAndUpdate(req.params.id, updateData, { runValidators: true });

            // Clean up removed old ImageKit files only after DB update succeeds and only if unreferenced
            for (const removed of plan.removedImages) {
                if (removed && removed.fileId) {
                    await imagekit.safeDeleteFile(removed.fileId, removed.url);
                }
            }

            if (wantsJsonResponse(req)) {
                return res.json({
                    success: true,
                    redirectUrl: `/farmers/${req.params.id}`,
                    message: "Listing updated successfully!"
                });
            }

            req.flash("success", "Listing updated successfully!");
            return saveSessionAndRedirect(req, res, `/farmers/${req.params.id}`);
        } catch (error) {
            console.error("Error updating listing:", error);
            await cleanupUploadedFiles(uploadedRecords);
            const msg = error && error.status === 400 ? error.message : "Error updating listing.";
            if (wantsJsonResponse(req)) {
                return res.status(error && error.status ? error.status : 500).json({ success: false, error: msg });
            }
            req.flash("error", msg);
            return res.redirect(`/farmers/${req.params.id}/edit`);
        }
    }
);

// Delete Listing (Owner only + safe ImageKit cleanup)
router.delete("/farmers/:id", farmerAuth, requireCsrf, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            req.flash("error", "Listing not found");
            return res.redirect("/farmers/my-listings");
        }

        const listing = await FarmersListing.findById(req.params.id);
        if (!listing) {
            req.flash("error", "Listing not found");
            return res.redirect("/farmers/my-listings");
        }
        if (!isListingOwner(listing, req.user)) {
            return denyListingOwnership(req, res, "You can only delete your own listings", "/farmers");
        }

        const existingImages = normalizeListingImages(listing);
        await FarmersListing.findByIdAndDelete(req.params.id);

        for (const img of existingImages) {
            if (img && img.fileId) {
                await imagekit.safeDeleteFile(img.fileId, img.url);
            }
        }

        req.flash("success", "Listing deleted successfully!");
        return saveSessionAndRedirect(req, res, "/farmers/my-listings");
    } catch (err) {
        console.error("Error deleting listing:", err);
        req.flash("error", "Unable to delete listing.");
        return res.redirect("/farmers/my-listings");
    }
});

module.exports = router;
