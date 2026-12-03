const express = require("express");
const router = express.Router();
const aiService = require("../utils/ai");
const { requireCsrf } = require("../middleware/csrf");
const { saveSessionAndRedirect } = require("../utils/authUser");

// Render Form
router.get("/crop-info", (req, res) => {
    res.render("crop-info", {
        currentUser: req.user,
        result: null,
        cropName: null
    });
});

// Handle Query
router.post("/crop-info", requireCsrf, async (req, res) => {
    try {
        const rawCrop = typeof req.body.cropName === "string" ? req.body.cropName.trim() : "";
        const cropName = rawCrop.slice(0, 80);
        if (!cropName) {
            req.flash("error", "Please enter a valid crop name.");
            return saveSessionAndRedirect(req, res, "/crop-info");
        }

        const aiResult = await aiService.getCropDetails(cropName);

        res.render("crop-info", {
            currentUser: req.user,
            result: aiResult,
            cropName
        });
    } catch (error) {
        console.error("AI Route Error:", error.message);
        req.flash("error", "Unable to fetch crop insights right now. Please try again later.");
        return saveSessionAndRedirect(req, res, "/crop-info");
    }
});

module.exports = router;
