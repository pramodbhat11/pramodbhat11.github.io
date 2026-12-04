const ImageKit = require("imagekit");
const path = require("path");

let client = null;
let configured = false;

try {
    if (
        process.env.IMAGEKIT_PUBLIC_KEY &&
        process.env.IMAGEKIT_PRIVATE_KEY &&
        process.env.IMAGEKIT_URL_ENDPOINT
    ) {
        client = new ImageKit({
            publicKey: process.env.IMAGEKIT_PUBLIC_KEY,
            privateKey: process.env.IMAGEKIT_PRIVATE_KEY,
            urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT
        });
        configured = true;
    } else {
        console.warn("WARNING: ImageKit keys missing in environment. Image uploads will fail.");
    }
} catch (error) {
    console.error("ImageKit Init Error:", error.message);
}

function validateImageMagic(buffer, mimetype) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
        return false;
    }

    const mime = String(mimetype || "").toLowerCase();
    const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isPng =
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a;
    const isWebp =
        buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
        buffer.subarray(8, 12).toString("ascii") === "WEBP";

    if (mime === "image/jpeg" || mime === "image/jpg") return isJpeg;
    if (mime === "image/png") return isPng;
    if (mime === "image/webp") return isWebp;
    return isJpeg || isPng || isWebp;
}

function sanitizeUploadFileName(originalName, prefix = "wtw") {
    const ext = path.extname(String(originalName || "")).toLowerCase();
    const safeExt = [".jpg", ".jpeg", ".png", ".webp"].includes(ext) ? ext : ".jpg";
    const randomSuffix = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${Date.now()}_${randomSuffix}${safeExt}`;
}

async function upload(options) {
    if (!client) {
        throw new Error("ImageKit is not configured on this server.");
    }
    return client.upload(options);
}

async function uploadImageBuffer(file, { folder = "/wastetowealth/farmers/", prefix = "farmer" } = {}) {
    if (!file || !Buffer.isBuffer(file.buffer)) {
        throw new Error("Missing image file buffer.");
    }
    if (!validateImageMagic(file.buffer, file.mimetype)) {
        const err = new Error("Invalid image file content. Only JPG, JPEG, PNG, and WEBP images are allowed.");
        err.status = 400;
        throw err;
    }

    const result = await upload({
        file: file.buffer,
        fileName: sanitizeUploadFileName(file.originalname, prefix),
        folder,
        useUniqueFileName: true
    });

    return {
        url: result.url,
        fileId: result.fileId || null,
        name: result.name || file.originalname || "",
        mimeType: file.mimetype || "",
        size: file.size || file.buffer.length
    };
}

/**
 * Deletes an ImageKit file only when it is no longer referenced by any listing or user record.
 */
async function safeDeleteFile(fileId, url) {
    if (!client || !fileId) {
        return false;
    }

    try {
        const FarmersListing = require("../models/FarmersListing");
        const FarmerLogin = require("../models/farmerlogin");
        const CompanyLogin = require("../models/companylogin");

        const urlMatch = url ? [{ image: url }, { coverImage: url }, { "images.url": url }] : [];
        const listingRef = await FarmersListing.exists({
            $or: [{ "images.fileId": fileId }, ...urlMatch]
        });
        if (listingRef) return false;

        const userOr = [{ pictureFileId: fileId }];
        if (url) userOr.push({ picture: url });

        const [farmerRef, companyRef] = await Promise.all([
            FarmerLogin.exists({ $or: userOr }),
            CompanyLogin.exists({ $or: userOr })
        ]);
        if (farmerRef || companyRef) return false;

        await client.deleteFile(fileId);
        return true;
    } catch (err) {
        console.warn("ImageKit safeDeleteFile skipped:", err && err.message ? err.message : err);
        return false;
    }
}

function getAuthenticationParameters() {
    if (!client) {
        throw new Error("ImageKit is not configured on this server.");
    }
    return client.getAuthenticationParameters();
}

module.exports = {
    isConfigured: () => configured,
    upload,
    uploadImageBuffer,
    safeDeleteFile,
    validateImageMagic,
    getAuthenticationParameters
};
