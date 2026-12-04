const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const Follow = require("../models/Follow");
const FarmerLogin = require("../models/farmerlogin");
const CompanyLogin = require("../models/companylogin");
const FarmersListing = require("../models/FarmersListing");
const CompanyListing = require("../models/CompanyListing");
const Request = require("../models/Request");
const Order = require("../models/Order");
const { isLoggedIn } = require("../middleware");
const { requireCsrf } = require("../middleware/csrf");
const imagekit = require("../utils/imagekit");
const { createImageUpload, runMulterMiddleware } = require("../utils/uploadMiddleware");
const { saveSessionAndRedirect, syncRoleRegistration } = require("../utils/authUser");
const { getCoverImageUrl } = require("../utils/listingImages");
const {
    computeProfileCompletion,
    getCreatedDate,
    getVisibleContact
} = require("../utils/profileMetrics");

const avatarUpload = createImageUpload({ maxFiles: 1 });

// Helper to get user model name
const getModelName = (user) => {
    if (user && user.constructor && user.constructor.modelName) {
        return user.constructor.modelName;
    }
    if (user && user.companyName) return "CompanyLogin";
    return "FarmerLogin";
};

// 1. Follow User
router.post("/follow/:id", requireCsrf, async (req, res) => {
    if (!req.isAuthenticated()) {
        return res.status(401).json({ success: false, error: "Please login to follow" });
    }

    try {
        const targetId = req.params.id;
        const { targetModel } = req.body; // 'FarmerLogin' or 'CompanyLogin'
        if (!mongoose.isValidObjectId(targetId) || (targetModel !== "FarmerLogin" && targetModel !== "CompanyLogin")) {
            return res.status(400).json({ success: false, error: "Invalid follow target." });
        }
        const currentUserId = req.user._id;
        const currentUserModel = getModelName(req.user);

        if (currentUserId.toString() === targetId.toString()) {
            return res.status(400).json({ success: false, error: "You cannot follow yourself" });
        }

        const existingFollow = await Follow.findOne({
            followerId: currentUserId,
            followingId: targetId
        });

        if (existingFollow) {
            return res.status(400).json({ success: false, error: "Already following this user" });
        }

        const newFollow = new Follow({
            followerId: currentUserId,
            followerModel: currentUserModel,
            followingId: targetId,
            followingModel: targetModel
        });

        await newFollow.save();
        res.json({ success: true, message: "Followed successfully" });

    } catch (error) {
        console.error("Follow Error:", error);
        res.status(500).json({ success: false, error: "Server error" });
    }
});

// 2. Unfollow User
router.post("/unfollow/:id", requireCsrf, async (req, res) => {
    if (!req.isAuthenticated()) {
        return res.status(401).json({ success: false, error: "Please login to unfollow" });
    }

    try {
        const targetId = req.params.id;
        if (!mongoose.isValidObjectId(targetId)) {
            return res.status(400).json({ success: false, error: "Invalid user ID." });
        }
        const currentUserId = req.user._id;

        await Follow.findOneAndDelete({
            followerId: currentUserId,
            followingId: targetId
        });

        res.json({ success: true, message: "Unfollowed successfully" });

    } catch (error) {
        console.error("Unfollow Error:", error);
        res.status(500).json({ success: false, error: "Server error" });
    }
});

// 3. View Profile (Unified) - Redirect /profile to /profile/:id
router.get("/profile", (req, res) => {
    if (req.isAuthenticated()) {
        const userType = getModelName(req.user);
        return res.redirect(`/profile/${req.user._id}?type=${userType}`);
    }
    req.flash("error", "Please login to view profile");
    res.redirect("/login");
});

// 3a. Edit Profile Page (Own Profile Only)
router.get("/profile/edit", isLoggedIn, (req, res) => {
    const userType = getModelName(req.user);
    const completion = computeProfileCompletion(req.user, userType);
    res.render("profile-edit", {
        currentUser: req.user,
        userType,
        completion
    });
});

// 3b. Save Profile Edits & Avatar/Logo Upload
router.post(
    "/profile/edit",
    isLoggedIn,
    runMulterMiddleware(avatarUpload.single("avatar"), "/profile/edit"),
    requireCsrf,
    async (req, res) => {
        const userType = getModelName(req.user);
        let newUploaded = null;

        try {
            if (req.file && !imagekit.validateImageMagic(req.file.buffer, req.file.mimetype)) {
                req.flash("error", "Only valid JPG, JPEG, PNG, or WEBP images are allowed.");
                return saveSessionAndRedirect(req, res, "/profile/edit");
            }

            if (userType === "CompanyLogin") {
                const company = await CompanyLogin.findById(req.user._id);
                if (!company) return res.redirect("/login");

                const {
                    companyName,
                    ownerName,
                    industryType,
                    contactNumber,
                    address,
                    district,
                    state,
                    companyDetails,
                    wasteTypesRequired,
                    gstNumber
                } = req.body;

                const cleanName = typeof companyName === "string" ? companyName.trim() : "";
                const cleanPhone = typeof contactNumber === "string" ? contactNumber.replace(/[\s\-()]/g, "").trim() : "";
                if (!cleanName || (cleanPhone && !/^\+?\d{10,15}$/.test(cleanPhone))) {
                    req.flash("error", "Please provide a valid company name and 10-15 digit contact number.");
                    return saveSessionAndRedirect(req, res, "/profile/edit");
                }

                const oldFileId = company.pictureFileId;
                const oldUrl = company.picture;

                if (req.file) {
                    newUploaded = await imagekit.uploadImageBuffer(req.file, {
                        folder: "/wastetowealth/avatars/",
                        prefix: "company_logo"
                    });
                    company.picture = newUploaded.url;
                    company.pictureFileId = newUploaded.fileId;
                }

                company.companyName = cleanName;
                company.ownerName = typeof ownerName === "string" ? ownerName.trim().slice(0, 120) : company.ownerName;
                company.industryType = typeof industryType === "string" ? industryType.trim().slice(0, 120) : company.industryType;
                if (cleanPhone) company.contactNumber = cleanPhone;
                company.address = typeof address === "string" ? address.trim().slice(0, 300) : company.address;
                company.location = {
                    district: typeof district === "string" ? district.trim().slice(0, 100) : (company.location && company.location.district) || "",
                    state: typeof state === "string" ? state.trim().slice(0, 100) : (company.location && company.location.state) || ""
                };
                company.companyDetails = typeof companyDetails === "string" ? companyDetails.trim().slice(0, 1000) : company.companyDetails;
                if (typeof wasteTypesRequired === "string") {
                    company.wasteTypesRequired = wasteTypesRequired
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean)
                        .slice(0, 20);
                }
                if (typeof gstNumber === "string") {
                    company.gstNumber = gstNumber.trim().slice(0, 40);
                }

                await company.save();
                await syncRoleRegistration({ role: "company", user: company, isCompleted: true });

                if (newUploaded && oldFileId && oldFileId !== newUploaded.fileId) {
                    await imagekit.safeDeleteFile(oldFileId, oldUrl);
                }
            } else {
                const farmer = await FarmerLogin.findById(req.user._id);
                if (!farmer) return res.redirect("/login");

                const { name, mobileNumber, location, village, farmDetails } = req.body;
                const cleanName = typeof name === "string" ? name.trim() : "";
                const cleanPhone = typeof mobileNumber === "string" ? mobileNumber.replace(/[\s\-()]/g, "").trim() : "";
                const cleanLoc = typeof location === "string" && location.trim()
                    ? location.trim()
                    : (typeof village === "string" ? village.trim() : "");

                if (!cleanName || !/^\+?\d{10,15}$/.test(cleanPhone) || !cleanLoc) {
                    req.flash("error", "Please enter your full name, a valid 10-15 digit phone number, and location.");
                    return saveSessionAndRedirect(req, res, "/profile/edit");
                }

                const oldFileId = farmer.pictureFileId;
                const oldUrl = farmer.picture;

                if (req.file) {
                    newUploaded = await imagekit.uploadImageBuffer(req.file, {
                        folder: "/wastetowealth/avatars/",
                        prefix: "farmer_avatar"
                    });
                    farmer.picture = newUploaded.url;
                    farmer.pictureFileId = newUploaded.fileId;
                }

                farmer.name = cleanName;
                farmer.mobileNumber = cleanPhone;
                farmer.location = cleanLoc;
                farmer.village = cleanLoc;
                farmer.farmDetails = typeof farmDetails === "string" ? farmDetails.trim().slice(0, 1000) : "";

                await farmer.save();
                await syncRoleRegistration({ role: "farmer", user: farmer, isCompleted: true });

                if (newUploaded && oldFileId && oldFileId !== newUploaded.fileId) {
                    await imagekit.safeDeleteFile(oldFileId, oldUrl);
                }
            }

            req.flash("success", "Profile updated successfully!");
            return saveSessionAndRedirect(req, res, `/profile/${req.user._id}?type=${userType}`);
        } catch (err) {
            console.error("Profile edit error:", err);
            if (newUploaded && newUploaded.fileId) {
                await imagekit.safeDeleteFile(newUploaded.fileId, newUploaded.url);
            }
            req.flash("error", "Unable to update profile.");
            return saveSessionAndRedirect(req, res, "/profile/edit");
        }
    }
);

// 3c. Account Settings (Privacy & Preferences)
router.get("/settings", isLoggedIn, (req, res) => {
    const userType = getModelName(req.user);
    const completion = computeProfileCompletion(req.user, userType);
    res.render("settings", {
        currentUser: req.user,
        userType,
        completion
    });
});

router.post("/settings", isLoggedIn, requireCsrf, async (req, res) => {
    try {
        const userType = getModelName(req.user);
        const showEmail = req.body.showEmail === "on" || req.body.showEmail === "true";
        const showPhone = req.body.showPhone === "on" || req.body.showPhone === "true";

        if (userType === "CompanyLogin") {
            await CompanyLogin.findByIdAndUpdate(req.user._id, {
                $set: { "privacy.showEmail": showEmail, "privacy.showPhone": showPhone }
            });
        } else {
            await FarmerLogin.findByIdAndUpdate(req.user._id, {
                $set: { "privacy.showEmail": showEmail, "privacy.showPhone": showPhone }
            });
        }

        req.flash("success", "Account privacy settings saved.");
        return saveSessionAndRedirect(req, res, "/settings");
    } catch (err) {
        console.error("Account settings save error:", err);
        req.flash("error", "Unable to save account settings.");
        return saveSessionAndRedirect(req, res, "/settings");
    }
});

// 3. View Profile (Specific ID)
router.get("/profile/:id", isLoggedIn, async (req, res) => {
    try {
        const userId = req.params.id;
        if (!mongoose.isValidObjectId(userId)) {
            req.flash("error", "User not found");
            return res.redirect("/");
        }
        const { type } = req.query;

        let userProfile;
        let listings = [];
        let modelName = "";

        if (type === "FarmerLogin") {
            userProfile = await FarmerLogin.findById(userId);
            modelName = "FarmerLogin";
        } else if (type === "CompanyLogin") {
            userProfile = await CompanyLogin.findById(userId);
            modelName = "CompanyLogin";
        } else {
            userProfile = await FarmerLogin.findById(userId);
            if (userProfile) {
                modelName = "FarmerLogin";
            } else {
                userProfile = await CompanyLogin.findById(userId);
                if (userProfile) {
                    modelName = "CompanyLogin";
                }
            }
        }

        if (!userProfile) {
            req.flash("error", "User not found");
            return res.redirect("/");
        }

        const isOwnProfile = Boolean(req.user && req.user._id.toString() === userProfile._id.toString());

        if (modelName === "FarmerLogin") {
            const rawListings = await FarmersListing.find({
                $or: [{ farmerId: userProfile._id }, { email: String(userProfile.email || "").toLowerCase() }]
            }).sort({ createdAt: -1 });
            listings = rawListings
                .filter((l) => isOwnProfile || !l.status || l.status === "ACTIVE")
                .map((l) => ({
                    ...l.toObject(),
                    coverUrl: getCoverImageUrl(l)
                }));
        } else {
            const rawListings = await CompanyListing.find({
                $or: [{ companyId: userProfile._id }, { contactEmail: String(userProfile.email || "").toLowerCase() }]
            }).sort({ createdAt: -1 });
            listings = rawListings.filter((l) => isOwnProfile || !l.status || l.status === "ACTIVE");
        }

        const activeListingsCount = listings.filter((l) => !l.status || l.status === "ACTIVE").length;

        // Completed orders count for this user
        const userRequests = await Request.find({
            $or: [{ senderId: userProfile._id }, { receiverId: userProfile._id }],
            status: "ACCEPTED"
        }).select("_id");
        const reqIds = userRequests.map((r) => r._id);
        const completedOrdersCount = reqIds.length
            ? await Order.countDocuments({ requestId: { $in: reqIds }, status: "COMPLETED" })
            : 0;

        // Stats
        const [followersCount, followingCount] = await Promise.all([
            Follow.countDocuments({ followingId: userId }),
            Follow.countDocuments({ followerId: userId })
        ]);

        let isFollowing = false;
        let hasAcceptedConnection = false;
        if (req.isAuthenticated() && !isOwnProfile) {
            const [followCheck, acceptedReq] = await Promise.all([
                Follow.findOne({ followerId: req.user._id, followingId: userId }),
                Request.findOne({
                    $or: [
                        { senderId: req.user._id, receiverId: userId, status: "ACCEPTED" },
                        { senderId: userId, receiverId: req.user._id, status: "ACCEPTED" }
                    ]
                })
            ]);
            isFollowing = Boolean(followCheck);
            hasAcceptedConnection = Boolean(acceptedReq);
        }

        const visibleContact = getVisibleContact(userProfile, modelName, {
            isOwner: isOwnProfile,
            hasAcceptedConnection
        });
        const joinedDate = getCreatedDate(userProfile);
        const completion = computeProfileCompletion(userProfile, modelName);

        res.render("profile", {
            profile: userProfile,
            listings,
            activeListingsCount,
            completedOrdersCount,
            followersCount,
            followingCount,
            isFollowing,
            isOwnProfile,
            visibleContact,
            joinedDate,
            completion,
            currentUser: req.user,
            userType: modelName
        });

    } catch (error) {
        console.error("Profile view error:", error);
        req.flash("error", "Error loading profile");
        res.redirect("/");
    }
});

// 4. View Followers List
router.get("/profile/:id/followers", isLoggedIn, async (req, res) => {
    try {
        const userId = req.params.id;
        if (!mongoose.isValidObjectId(userId)) {
            req.flash("error", "User not found");
            return res.redirect("/");
        }
        const followers = await Follow.find({ followingId: userId }).populate('followerId');
        res.render("follow-list", { title: "Followers", list: followers, type: 'followers', currentUser: req.user });
    } catch (e) {
        console.error(e);
        res.redirect("/");
    }
});

// 5. View Following List
router.get("/profile/:id/following", isLoggedIn, async (req, res) => {
    try {
        const userId = req.params.id;
        if (!mongoose.isValidObjectId(userId)) {
            req.flash("error", "User not found");
            return res.redirect("/");
        }
        const following = await Follow.find({ followerId: userId }).populate('followingId');
        res.render("follow-list", { title: "Following", list: following, type: 'following', currentUser: req.user });
    } catch (e) {
        console.error(e);
        res.redirect("/");
    }
});

module.exports = router;
