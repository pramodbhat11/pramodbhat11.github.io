const MAX_LISTING_IMAGES = 5;
const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_MIME_TYPES = new Set([
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp"
]);

function normalizeListingImages(listing) {
    if (!listing) return [];

    const rawImages = Array.isArray(listing.images) ? listing.images : [];
    const cleaned = rawImages
        .filter((img) => img && typeof img.url === "string" && img.url.trim())
        .map((img, idx) => ({
            url: img.url.trim(),
            fileId: img.fileId || null,
            name: img.name || `Image ${idx + 1}`,
            mimeType: img.mimeType || "",
            size: Number(img.size) || 0,
            isCover: Boolean(img.isCover),
            order: Number.isFinite(Number(img.order)) ? Number(img.order) : idx
        }))
        .sort((a, b) => a.order - b.order);

    if (cleaned.length > 0) {
        const preferredCover = listing.coverImage || listing.image || "";
        let coverIndex = cleaned.findIndex((img) => img.isCover);
        if (coverIndex === -1 && preferredCover) {
            coverIndex = cleaned.findIndex((img) => img.url === preferredCover);
        }
        if (coverIndex === -1) coverIndex = 0;

        return cleaned.map((img, idx) => ({
            ...img,
            isCover: idx === coverIndex,
            order: idx
        }));
    }

    if (listing.image && typeof listing.image === "string" && listing.image.trim()) {
        return [
            {
                url: listing.image.trim(),
                fileId: null,
                name: listing.wastetype ? `${listing.wastetype} cover` : "Listing photo",
                mimeType: "",
                size: 0,
                isCover: true,
                order: 0
            }
        ];
    }

    return [];
}

function getCoverImageUrl(listing, fallback = "/images/cat-sugarcane.jpg") {
    const normalized = normalizeListingImages(listing);
    const cover = normalized.find((img) => img.isCover) || normalized[0];
    return cover ? cover.url : fallback;
}

/**
 * Parses and validates the edit image manifest so existing unremoved images are preserved,
 * reordered, and cover selection is applied within the 5-image cap.
 */
function resolveEditImagePlan({ existingImages, imageManifestRaw, uploadedCount }) {
    const currentByUrl = new Map(existingImages.map((img) => [img.url, img]));

    if (!imageManifestRaw || typeof imageManifestRaw !== "string" || !imageManifestRaw.trim()) {
        // Legacy fallback (no JS / plain file input): replace only if new uploads arrived, otherwise keep existing.
        if (uploadedCount > MAX_LISTING_IMAGES) {
            throw new Error(`You can upload up to ${MAX_LISTING_IMAGES} images per listing.`);
        }
        if (uploadedCount > 0 && existingImages.length + uploadedCount <= MAX_LISTING_IMAGES) {
            const items = [
                ...existingImages.map((img) => ({ kind: "existing", existing: img, isCover: img.isCover })),
                ...Array.from({ length: uploadedCount }, (_, idx) => ({
                    kind: "new",
                    fileIndex: idx,
                    isCover: existingImages.length === 0 && idx === 0
                }))
            ];
            return { items, removedImages: [] };
        }
        if (uploadedCount > 0) {
            const items = Array.from({ length: uploadedCount }, (_, idx) => ({
                kind: "new",
                fileIndex: idx,
                isCover: idx === 0
            }));
            return { items, removedImages: existingImages };
        }
        return {
            items: existingImages.map((img, idx) => ({
                kind: "existing",
                existing: img,
                isCover: img.isCover || idx === 0
            })),
            removedImages: []
        };
    }

    let parsed;
    try {
        parsed = JSON.parse(imageManifestRaw);
    } catch (_) {
        const err = new Error("Invalid image order payload.");
        err.status = 400;
        throw err;
    }

    if (!Array.isArray(parsed)) {
        const err = new Error("Invalid image order payload.");
        err.status = 400;
        throw err;
    }

    if (parsed.length === 0) {
        const err = new Error("Please keep or upload at least 1 image for your listing.");
        err.status = 400;
        throw err;
    }

    if (parsed.length > MAX_LISTING_IMAGES) {
        const err = new Error(`A maximum of ${MAX_LISTING_IMAGES} images is allowed per listing.`);
        err.status = 400;
        throw err;
    }

    const items = [];
    const keptUrls = new Set();
    const usedNewIndices = new Set();

    for (const entry of parsed) {
        if (!entry || typeof entry !== "object") continue;

        if (entry.kind === "existing" && typeof entry.url === "string") {
            const existing = currentByUrl.get(entry.url);
            if (!existing || keptUrls.has(existing.url)) {
                continue;
            }
            keptUrls.add(existing.url);
            items.push({
                kind: "existing",
                existing,
                isCover: Boolean(entry.isCover)
            });
        } else if (entry.kind === "new") {
            const fileIndex = Number(entry.fileIndex);
            if (
                !Number.isInteger(fileIndex) ||
                fileIndex < 0 ||
                fileIndex >= uploadedCount ||
                usedNewIndices.has(fileIndex)
            ) {
                const err = new Error("Uploaded image references do not match the selected files.");
                err.status = 400;
                throw err;
            }
            usedNewIndices.add(fileIndex);
            items.push({
                kind: "new",
                fileIndex,
                isCover: Boolean(entry.isCover)
            });
        }
    }

    if (items.length === 0) {
        const err = new Error("Please keep or upload at least 1 image for your listing.");
        err.status = 400;
        throw err;
    }

    if (!items.some((item) => item.isCover)) {
        items[0].isCover = true;
    }

    const removedImages = existingImages.filter((img) => !keptUrls.has(img.url));
    return { items, removedImages };
}

function finalizeGalleryImages(orderedItems) {
    if (!Array.isArray(orderedItems) || orderedItems.length === 0) {
        return { images: [], coverImage: "" };
    }

    let coverIndex = orderedItems.findIndex((item) => item.isCover);
    if (coverIndex === -1) coverIndex = 0;

    const images = orderedItems.map((item, idx) => ({
        url: item.url,
        fileId: item.fileId || null,
        name: item.name || `Image ${idx + 1}`,
        mimeType: item.mimeType || "",
        size: Number(item.size) || 0,
        isCover: idx === coverIndex,
        order: idx
    }));

    return {
        images,
        coverImage: images[coverIndex].url
    };
}

module.exports = {
    MAX_LISTING_IMAGES,
    MAX_IMAGE_SIZE_BYTES,
    ALLOWED_IMAGE_MIME_TYPES,
    normalizeListingImages,
    getCoverImageUrl,
    resolveEditImagePlan,
    finalizeGalleryImages
};
