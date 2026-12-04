const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const Notification = require("../models/Notification");
const { isLoggedIn } = require("../middleware");
const { requireCsrf } = require("../middleware/csrf");
const { getModelByName, saveSessionAndRedirect } = require("../utils/authUser");
const { getSafeRedirectTarget } = require("../utils/appUrl");

function getUserModelName(user) {
    if (user && user.constructor && user.constructor.modelName) {
        return user.constructor.modelName;
    }
    return user && user.companyName ? "CompanyLogin" : "FarmerLogin";
}

router.get("/notifications", isLoggedIn, async (req, res) => {
    try {
        const userModel = getUserModelName(req.user);
        const notifications = await Notification.find({
            userId: req.user._id,
            userModel
        })
            .sort({ createdAt: -1 })
            .limit(100);

        const unreadCount = notifications.filter((n) => !n.read).length;

        res.render("notifications", {
            currentUser: req.user,
            notifications,
            unreadCount,
            getModelByName
        });
    } catch (err) {
        console.error("Notifications error:", err);
        req.flash("error", "Unable to load notifications right now.");
        return saveSessionAndRedirect(req, res, "/dashboard");
    }
});

router.post("/notifications/read-all", isLoggedIn, requireCsrf, async (req, res) => {
    try {
        const userModel = getUserModelName(req.user);
        await Notification.updateMany(
            { userId: req.user._id, userModel, read: false },
            { $set: { read: true } }
        );

        if (req.xhr || (req.accepts("json") && !req.accepts("html"))) {
            return res.json({ success: true });
        }
        req.flash("success", "All notifications marked as read.");
        return saveSessionAndRedirect(req, res, "/notifications");
    } catch (err) {
        console.error("Mark all notifications read error:", err);
        if (req.xhr || (req.accepts("json") && !req.accepts("html"))) {
            return res.status(500).json({ success: false, error: "Server error" });
        }
        req.flash("error", "Could not update notifications.");
        return saveSessionAndRedirect(req, res, "/notifications");
    }
});

router.get("/notifications/:id/open", isLoggedIn, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.redirect("/notifications");
        }
        const userModel = getUserModelName(req.user);
        const notif = await Notification.findOneAndUpdate(
            { _id: req.params.id, userId: req.user._id, userModel },
            { $set: { read: true } },
            { new: true }
        );
        const target = notif && notif.link ? getSafeRedirectTarget(req, notif.link, "/notifications") : "/notifications";
        return res.redirect(target);
    } catch (err) {
        console.error("Open notification error:", err);
        return res.redirect("/notifications");
    }
});

router.post("/notifications/:id/read", isLoggedIn, requireCsrf, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ success: false, error: "Invalid notification ID." });
        }
        const userModel = getUserModelName(req.user);
        await Notification.findOneAndUpdate(
            { _id: req.params.id, userId: req.user._id, userModel },
            { $set: { read: true } }
        );

        if (req.xhr || (req.accepts("json") && !req.accepts("html"))) {
            return res.json({ success: true });
        }
        return saveSessionAndRedirect(req, res, "/notifications");
    } catch (err) {
        console.error("Mark notification read error:", err);
        if (req.xhr || (req.accepts("json") && !req.accepts("html"))) {
            return res.status(500).json({ success: false, error: "Server error" });
        }
        return saveSessionAndRedirect(req, res, "/notifications");
    }
});

module.exports = router;
