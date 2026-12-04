const multer = require("multer");
const { ALLOWED_IMAGE_MIME_TYPES, MAX_IMAGE_SIZE_BYTES, MAX_LISTING_IMAGES } = require("./listingImages");

const storage = multer.memoryStorage();

function createImageUpload({ maxFiles = MAX_LISTING_IMAGES, maxSizeBytes = MAX_IMAGE_SIZE_BYTES } = {}) {
    return multer({
        storage,
        limits: {
            fileSize: maxSizeBytes,
            files: maxFiles
        },
        fileFilter: (req, file, cb) => {
            if (file && ALLOWED_IMAGE_MIME_TYPES.has(String(file.mimetype || "").toLowerCase())) {
                return cb(null, true);
            }
            const err = new Error("Only JPG, JPEG, PNG, and WEBP images are allowed.");
            err.status = 400;
            return cb(err);
        }
    });
}

function runMulterMiddleware(middleware, redirectFallback) {
    return (req, res, next) => {
        middleware(req, res, (err) => {
            if (!err) return next();

            let message = err.message || "Invalid file upload.";
            if (err.code === "LIMIT_FILE_SIZE") {
                message = "Each image must be 5 MB or smaller.";
            } else if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE") {
                message = `You can upload a maximum of ${MAX_LISTING_IMAGES} images.`;
            }

            const wantsJson =
                req.xhr ||
                req.headers["x-requested-with"] === "XMLHttpRequest" ||
                (req.accepts("json") && !req.accepts("html"));

            if (wantsJson) {
                return res.status(400).json({ success: false, error: message });
            }

            if (typeof req.flash === "function") {
                req.flash("error", message);
            }
            const target = typeof redirectFallback === "function" ? redirectFallback(req) : redirectFallback;
            return res.redirect(target || "back");
        });
    };
}

module.exports = {
    createImageUpload,
    runMulterMiddleware
};
