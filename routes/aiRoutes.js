const express = require("express");
const router = express.Router();
const aiService = require("../utils/ai");
const { isLoggedIn } = require("../middleware");
const { requireCsrf } = require("../middleware/csrf");
const { createRateLimiter } = require("../middleware/security");
const { saveSessionAndRedirect } = require("../utils/authUser");

const cropAiLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 25,
    keyPrefix: "crop-ai",
    message: "Too many Crop AI queries. Please wait a few minutes before trying again."
});

function wantsJson(req) {
    return Boolean(req.xhr || (req.accepts("json") && !req.accepts("html")));
}

router.get("/crop-info", isLoggedIn, (req, res) => {
    res.render("crop-info", {
        currentUser: req.user,
        result: null,
        cropName: null,
        modelName: aiService.getConfiguredGroqModel(),
        isAiConfigured: Boolean((process.env.GROQ_API_KEY || "").trim())
    });
});

router.post("/crop-info", isLoggedIn, cropAiLimiter, requireCsrf, async (req, res) => {
    const rawCrop = typeof req.body.cropName === "string" ? req.body.cropName.trim() : "";

    try {
        const cropName = aiService.sanitizeCropInput(rawCrop);
        const aiResult = await aiService.getCropDetails(cropName);

        if (wantsJson(req)) {
            return res.json({
                success: true,
                cropName,
                model: aiService.getConfiguredGroqModel(),
                result: aiResult
            });
        }

        return res.render("crop-info", {
            currentUser: req.user,
            result: aiResult,
            cropName,
            modelName: aiService.getConfiguredGroqModel(),
            isAiConfigured: true
        });
    } catch (error) {
        const status = error && Number.isInteger(error.status) ? error.status : 500;
        const userMessage = error instanceof aiService.CropAiError
            ? error.message
            : "Unable to fetch crop insights right now. Please try again later.";

        console.error("Crop AI Route Error:", error && error.code ? error.code : error.message);

        if (wantsJson(req)) {
            return res.status(status).json({ success: false, error: userMessage });
        }

        req.flash("error", userMessage);
        return saveSessionAndRedirect(req, res, "/crop-info");
    }
});

module.exports = router;
