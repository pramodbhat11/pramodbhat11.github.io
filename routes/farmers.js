const express = require("express");
const router = express.Router();
const multer = require("multer");
const path = require("path");
const FarmersListing = require("../models/FarmersListing");
const FarmerLogin = require("../models/farmerlogin");
const CompanyListing = require("../models/CompanyListing");
const CompanyLogin = require("../models/companylogin");
const { farmerAuth, isLoggedIn } = require("../middleware");
const imagekit = require("../utils/imagekit");

const { requireCsrf } = require("../middleware/csrf");
const {
    saveSessionAndRedirect,
    syncRoleRegistration
} = require("../utils/authUser");
const { acquireSubmissionToken, issueSubmissionToken } = require("../utils/submissionGuard");

// Configure multer for file uploads (Memory Storage with 5MB limit and image MIME validation)
const storage = multer.memoryStorage();
const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (file && /^image\/(jpeg|png|webp|gif)$/i.test(file.mimetype)) {
            return cb(null, true);
        }
        const err = new Error("Only JPEG, PNG, WEBP, or GIF images are allowed.");
        err.status = 400;
        return cb(err);
    }
});

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

// Listings (All - requires login)
router.get("/farmers/all", isLoggedIn, async (req, res) => {
    try {
        const { search } = req.query;
        let query = {};
        if (search && typeof search === "string") {
            query.wastetype = { $regex: escapeRegex(search), $options: "i" };
        }
        const listings = await FarmersListing.find(query);
        res.render("index", { allListings: listings, currentUser: req.user, search });
    } catch (err) {
        console.error("Error fetching farmer listings:", err);
        res.redirect("/");
    }
});

// Farmer listings (requires login)
router.get("/farmer/listings", isLoggedIn, async (req, res) => {
    try {
        const { search } = req.query;
        let query = {};
        if (search && typeof search === "string") {
            query.wastetype = { $regex: escapeRegex(search), $options: "i" };
        }
        const listings = await FarmersListing.find(query);
        let suggestedListings = [];
        if (listings.length === 0 && search) {
            suggestedListings = await FarmersListing.find({}).sort({ createdAt: -1 }).limit(3);
        }
        res.render("index", { allListings: listings, currentUser: req.user, search, suggestedListings });
    } catch (err) {
        console.error("Error fetching farmer listings:", err);
        res.redirect("/");
    }
});

// Restricted Listings (Logged in)
router.get("/farmers", isLoggedIn, async (req, res) => {
    try {
        const { search } = req.query;
        let query = {};
        if (search && typeof search === "string") {
            query.wastetype = { $regex: escapeRegex(search), $options: "i" };
        }
        const listings = await FarmersListing.find(query);
        res.render("index", { allListings: listings, currentUser: req.user, search });
    } catch (err) {
        console.error("Error fetching farmer listings:", err);
        res.redirect("/");
    }
});

// New Listing Form
router.get("/farmers/new", farmerAuth, (req, res) => {
    const submissionToken = issueSubmissionToken(req, "farmer-listing");
    res.render("newlisting", { currentUser: req.user, submissionToken });
});

// Create Listing
router.post("/farmers", farmerAuth, upload.single("image"), requireCsrf, async (req, res) => {
    const guard = acquireSubmissionToken(req, "farmer-listing", req.body._submissionToken);
    if (!guard.ok) {
        req.flash("success", "Your listing has already been submitted.");
        return saveSessionAndRedirect(req, res, "/farmers");
    }

    try {
        const { wastetype, quantity, price, location, farmerName, contactPhone } = req.body;

        if (!req.file) {
            req.flash("error", "Image upload is required");
            return saveSessionAndRedirect(req, res, "/farmers/new");
        }

        const finalFarmerName = farmerName || req.user.name;
        const finalContactPhone = contactPhone || req.user.mobileNumber;
        const finalEmail = req.user.email;

        if (!finalFarmerName) {
            req.flash("error", "Farmer name is required. Please enter your name.");
            return saveSessionAndRedirect(req, res, "/farmers/new");
        }

        if (!finalContactPhone) {
            req.flash("error", "Contact phone is required. Please enter your phone number.");
            return saveSessionAndRedirect(req, res, "/farmers/new");
        }

        try {
            const result = await imagekit.upload({
                file: req.file.buffer,
                fileName: "farmer_" + Date.now() + path.extname(req.file.originalname),
                folder: "/wastetowealth/farmers/"
            });

            const newListing = new FarmersListing({
                farmerName: finalFarmerName,
                wastetype,
                quantity,
                price,
                location,
                contactPhone: finalContactPhone,
                email: finalEmail,
                image: result.url
            });

            await newListing.save();
            req.flash("success", "Listing created successfully!");
            return saveSessionAndRedirect(req, res, "/farmers");
        } catch (uploadObjErr) {
            console.error("ImageKit upload error:", uploadObjErr);
            req.flash("error", "Error uploading image to cloud.");
            return saveSessionAndRedirect(req, res, "/farmers/new");
        }
    } catch (error) {
        console.error("Error creating listing:", error);
        req.flash("error", "Error creating listing.");
        return saveSessionAndRedirect(req, res, "/farmers/new");
    } finally {
        guard.release();
    }
});

// Match Logic Route
router.get("/farmers/match/:id", isLoggedIn, async (req, res) => {
    try {
        const currentListing = await FarmersListing.findById(req.params.id);

        if (!currentListing) {
            req.flash("error", "Listing not found");
            return res.redirect("/farmers");
        }

        const safeWaste = escapeRegex(currentListing.wastetype);
        const safeLoc = escapeRegex(currentListing.location);

        const similarListings = await FarmersListing.find({
            _id: { $ne: currentListing._id },
            wastetype: { $regex: new RegExp(safeWaste, "i") },
            location: { $regex: new RegExp(safeLoc, "i") }
        }).limit(5);

        let finalSimilarListings = similarListings;
        if (similarListings.length === 0) {
            finalSimilarListings = await FarmersListing.find({
                _id: { $ne: currentListing._id },
                wastetype: { $regex: new RegExp(safeWaste, "i") }
            }).limit(5);
        }

        const matchingCompanies = await CompanyListing.find({
            wastetypeRequired: { $regex: new RegExp(safeWaste, "i") }
        }).sort({ requiredQuantity: -1 });

        res.render("show", {
            listing: currentListing,
            currentUser: req.user,
            similarListings: finalSimilarListings,
            matchingCompanies: matchingCompanies
        });
    } catch (err) {
        console.error("Error finding matching listings:", err);
        req.flash("error", "Error finding matching listings");
        res.redirect("/farmers");
    }
});

// Show Listing
router.get("/farmers/:id", isLoggedIn, async (req, res) => {
    try {
        const listing = await FarmersListing.findById(req.params.id);

        if (!listing) {
            req.flash("error", "Listing not found");
            return res.redirect("/farmers");
        }

        const safeWaste = escapeRegex(listing.wastetype);
        const safeLoc = escapeRegex(listing.location);

        const similarListings = await FarmersListing.find({
            _id: { $ne: listing._id },
            wastetype: { $regex: new RegExp(safeWaste, "i") },
            location: { $regex: new RegExp(safeLoc, "i") }
        }).limit(5);

        let finalSimilarListings = similarListings;
        if (similarListings.length === 0) {
            finalSimilarListings = await FarmersListing.find({
                _id: { $ne: listing._id },
                wastetype: { $regex: new RegExp(safeWaste, "i") }
            }).limit(5);
        }

        const matchingCompanies = await CompanyListing.find({
            wastetypeRequired: { $regex: new RegExp(safeWaste, "i") }
        }).sort({ requiredQuantity: -1 });

        let listingOwner = null;
        let connectionStatus = "none";
        let conversationId = null;

        if (listing.email) {
            listingOwner = await FarmerLogin.findOne({ email: listing.email.toLowerCase() });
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

        res.render("show", {
            listing: listing,
            currentUser: req.user,
            similarListings: finalSimilarListings,
            matchingCompanies: matchingCompanies,
            listingOwner,
            connectionStatus,
            conversationId,
            listingOwnerRole: "FarmerLogin"
        });
    } catch (err) {
        console.error("Error fetching listing:", err);
        req.flash("error", "Error fetching listing");
        res.redirect("/farmers");
    }
});

// Edit Listing Form
router.get("/farmers/:id/edit", farmerAuth, async (req, res) => {
    const listing = await FarmersListing.findById(req.params.id);
    if (!listing) {
        req.flash("error", "Listing not found");
        return res.redirect("/farmers");
    }
    if (listing.email !== req.user.email) {
        req.flash("error", "You can only edit your own listings");
        return res.status(403).redirect("/farmers");
    }
    res.render("edit", { listing, currentUser: req.user });
});

// Update Listing
router.put("/farmers/:id", farmerAuth, upload.single("image"), requireCsrf, async (req, res) => {
    try {
        const existingListing = await FarmersListing.findById(req.params.id);
        if (!existingListing) {
            req.flash("error", "Listing not found");
            return res.redirect("/farmers");
        }
        if (existingListing.email !== req.user.email) {
            req.flash("error", "You can only edit your own listings");
            return res.status(403).redirect("/farmers");
        }

        const { wastetype, quantity, price, location, farmerName, contactPhone } = req.body;

        const finalFarmerName = farmerName || req.user.name;
        const finalContactPhone = contactPhone || req.user.mobileNumber;
        const finalEmail = req.user.email;

        if (!finalFarmerName) {
            req.flash("error", "Farmer name is required. Please enter your name.");
            return res.redirect(`/farmers/${req.params.id}/edit`);
        }

        if (!finalContactPhone) {
            req.flash("error", "Contact phone is required. Please enter your phone number.");
            return res.redirect(`/farmers/${req.params.id}/edit`);
        }

        let updateData = {
            farmerName: finalFarmerName,
            wastetype,
            quantity,
            price,
            location,
            contactPhone: finalContactPhone,
            email: finalEmail
        };

        if (req.file) {
            try {
                const result = await imagekit.upload({
                    file: req.file.buffer,
                    fileName: "farmer_" + Date.now() + path.extname(req.file.originalname),
                    folder: "/wastetowealth/farmers/"
                });
                updateData.image = result.url;
            } catch (uploadObjErr) {
                console.error("ImageKit upload error on update:", uploadObjErr);
                req.flash("error", "Error uploading image to cloud.");
                return res.redirect(`/farmers/${req.params.id}/edit`);
            }
        }

        await FarmersListing.findByIdAndUpdate(req.params.id, updateData);
        req.flash("success", "Listing updated successfully!");
        res.redirect("/farmers");
    } catch (error) {
        console.error("Error updating listing:", error);
        req.flash("error", "Error updating listing.");
        res.redirect(`/farmers/${req.params.id}/edit`);
    }
});

// Delete Listing
router.delete("/farmers/:id", farmerAuth, requireCsrf, async (req, res) => {
    const listing = await FarmersListing.findById(req.params.id);
    if (!listing) {
        req.flash("error", "Listing not found");
        return res.redirect("/farmers");
    }
    if (listing.email !== req.user.email) {
        req.flash("error", "You can only delete your own listings");
        return res.status(403).redirect("/farmers");
    }

    await FarmersListing.findByIdAndDelete(req.params.id);
    req.flash("success", "Listing deleted successfully!");
    res.redirect("/farmers");
});

module.exports = router;
