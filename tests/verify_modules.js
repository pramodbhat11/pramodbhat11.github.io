const assert = require("assert");
const path = require("path");
const ejs = require("ejs");
const ejsMate = require("ejs-mate");
const mongoose = require("mongoose");

const {
    MAX_LISTING_IMAGES,
    finalizeGalleryImages,
    getCoverImageUrl,
    normalizeListingImages,
    resolveEditImagePlan
} = require("../utils/listingImages");
const imagekit = require("../utils/imagekit");
const {
    computeProfileCompletion,
    getCreatedDate,
    getVisibleContact
} = require("../utils/profileMetrics");

function renderLayoutView(relPath, locals) {
    return new Promise((resolve, reject) => {
        ejsMate(
            path.resolve(relPath),
            { settings: { views: path.resolve("views") }, ...locals },
            (err, html) => (err ? reject(err) : resolve(html))
        );
    });
}

async function runTests() {
    // 1. Magic byte validation
    const jpgBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const webpBuf = Buffer.from("RIFF1234WEBP");
    const fakeJpgBuf = Buffer.from("<!DOCTYPE html><script>alert(1)</script>");

    assert.strictEqual(imagekit.validateImageMagic(jpgBuf, "image/jpeg"), true);
    assert.strictEqual(imagekit.validateImageMagic(pngBuf, "image/png"), true);
    assert.strictEqual(imagekit.validateImageMagic(webpBuf, "image/webp"), true);
    assert.strictEqual(imagekit.validateImageMagic(fakeJpgBuf, "image/jpeg"), false);
    assert.strictEqual(imagekit.validateImageMagic(pngBuf, "image/jpeg"), false);

    // 2. Legacy single-image listing backward compatibility
    const legacyListing = {
        _id: new mongoose.Types.ObjectId(),
        wastetype: "Rice Husk",
        image: "https://ik.imagekit.io/demo/legacy.jpg"
    };
    const legacyGallery = normalizeListingImages(legacyListing);
    assert.strictEqual(legacyGallery.length, 1);
    assert.strictEqual(legacyGallery[0].url, "https://ik.imagekit.io/demo/legacy.jpg");
    assert.strictEqual(legacyGallery[0].isCover, true);
    assert.strictEqual(getCoverImageUrl(legacyListing), "https://ik.imagekit.io/demo/legacy.jpg");

    // 3. Multi-image creation & cover selection (up to 5)
    const fiveUploaded = Array.from({ length: 5 }, (_, i) => ({
        url: `https://ik.imagekit.io/demo/img_${i}.jpg`,
        fileId: `fid_${i}`,
        name: `img_${i}.jpg`,
        mimeType: "image/jpeg",
        size: 10000 + i,
        isCover: i === 2
    }));
    const finalizedFive = finalizeGalleryImages(fiveUploaded);
    assert.strictEqual(finalizedFive.images.length, MAX_LISTING_IMAGES);
    assert.strictEqual(finalizedFive.coverImage, "https://ik.imagekit.io/demo/img_2.jpg");
    assert.strictEqual(finalizedFive.images[2].isCover, true);

    // 4. Edit image plan: keep 2, remove 1, add 1, change cover, reject >5, reject spoofed URL
    const existing = [
        { url: "https://ik.imagekit.io/demo/a.jpg", fileId: "fa", name: "a.jpg", isCover: true, order: 0 },
        { url: "https://ik.imagekit.io/demo/b.jpg", fileId: "fb", name: "b.jpg", isCover: false, order: 1 },
        { url: "https://ik.imagekit.io/demo/c.jpg", fileId: "fc", name: "c.jpg", isCover: false, order: 2 }
    ];
    const editManifest = JSON.stringify([
        { kind: "existing", url: "https://ik.imagekit.io/demo/c.jpg", isCover: false },
        { kind: "new", fileIndex: 0, isCover: true },
        { kind: "existing", url: "https://evil.example/spoof.jpg", isCover: false }
    ]);
    const editPlan = resolveEditImagePlan({
        existingImages: existing,
        imageManifestRaw: editManifest,
        uploadedCount: 1
    });
    assert.strictEqual(editPlan.items.length, 2);
    assert.strictEqual(editPlan.items[0].existing.url, "https://ik.imagekit.io/demo/c.jpg");
    assert.strictEqual(editPlan.items[1].kind, "new");
    assert.strictEqual(editPlan.items[1].isCover, true);
    assert.strictEqual(editPlan.removedImages.length, 2); // a.jpg and b.jpg removed

    assert.throws(() => {
        resolveEditImagePlan({
            existingImages: existing,
            imageManifestRaw: JSON.stringify(Array.from({ length: 6 }, (_, i) => ({ kind: "new", fileIndex: i }))),
            uploadedCount: 6
        });
    }, /maximum of 5/i);

    assert.throws(() => {
        resolveEditImagePlan({
            existingImages: existing,
            imageManifestRaw: "[]",
            uploadedCount: 0
        });
    }, /at least 1 image/i);

    // 5. Profile completion, join date fallback, and privacy filtering
    const farmerId = new mongoose.Types.ObjectId();
    const farmerUser = {
        _id: farmerId,
        name: "Pramod Bhat",
        email: "farmer@example.com",
        mobileNumber: "9876543210",
        location: "Hubli",
        farmDetails: "Sugarcane farm",
        picture: "https://ik.imagekit.io/demo/p.jpg",
        privacy: { showEmail: false, showPhone: false }
    };
    const joinDate = getCreatedDate(farmerUser);
    assert(joinDate instanceof Date);
    assert.strictEqual(computeProfileCompletion(farmerUser, "FarmerLogin").percent, 100);
    assert.deepStrictEqual(
        getVisibleContact(farmerUser, "FarmerLogin", { isOwner: false, hasAcceptedConnection: false }),
        { email: null, phone: null }
    );
    assert.deepStrictEqual(
        getVisibleContact(farmerUser, "FarmerLogin", { isOwner: false, hasAcceptedConnection: true }),
        { email: "farmer@example.com", phone: "9876543210" }
    );

    // 6. Navbar role-based dropdown verification (9 Farmer items, 9 Company items)
    const farmerConstructor = { modelName: "FarmerLogin" };
    const companyConstructor = { modelName: "CompanyLogin" };
    const farmerSessionUser = { ...farmerUser, constructor: farmerConstructor };
    const companySessionUser = {
        _id: new mongoose.Types.ObjectId(),
        companyName: "GreenBio Industries",
        ownerName: "Anil",
        industryType: "Bioenergy",
        address: "Dharwad",
        contactNumber: "9988776655",
        email: "co@example.com",
        companyDetails: "Biomass buyer",
        picture: null,
        privacy: { showEmail: true, showPhone: false },
        constructor: companyConstructor
    };

    const farmerNavHtml = await ejs.renderFile(path.resolve("views/partials/navbar.ejs"), {
        currentUser: farmerSessionUser,
        activePage: "dashboard",
        csrfToken: "csrf",
        unreadNotificationsCount: 2,
        unreadMessagesCount: 1,
        pendingRequestsCount: 3
    });
    for (const label of ["My Profile", "Dashboard", "My Listings", "Messages", "Purchase Requests", "My Orders", "Notifications", "Account Settings", "Sign Out"]) {
        assert(farmerNavHtml.includes(label), `Farmer dropdown missing: ${label}`);
    }
    assert(!farmerNavHtml.includes("Company Requirements"));

    const companyNavHtml = await ejs.renderFile(path.resolve("views/partials/navbar.ejs"), {
        currentUser: companySessionUser,
        activePage: "dashboard",
        csrfToken: "csrf",
        unreadNotificationsCount: 0,
        unreadMessagesCount: 0,
        pendingRequestsCount: 0
    });
    for (const label of ["My Profile", "Dashboard", "Company Requirements", "Sent Purchase Requests", "Messages", "My Orders", "Notifications", "Account Settings", "Sign Out"]) {
        assert(companyNavHtml.includes(label), `Company dropdown missing: ${label}`);
    }
    assert(!companyNavHtml.includes("/farmers/my-listings"));

    // 7. Render-test all new and updated EJS views
    const baseLocals = {
        currentUser: farmerSessionUser,
        csrfToken: "csrf",
        success: [],
        error: [],
        unreadNotificationsCount: 0,
        unreadMessagesCount: 0,
        pendingRequestsCount: 0
    };

    await ejs.renderFile(path.resolve("views/newlisting.ejs"), { ...baseLocals, submissionToken: "sub1" });
    await ejs.renderFile(path.resolve("views/edit.ejs"), {
        ...baseLocals,
        listing: {
            _id: new mongoose.Types.ObjectId(),
            farmerName: "Pramod",
            wastetype: "Sugarcane Bagasse",
            quantity: 500,
            price: 12,
            location: "Hubli",
            contactPhone: "9876543210",
            status: "ACTIVE",
            description: "Dry bagasse",
            image: finalizedFive.coverImage
        },
        galleryImages: finalizedFive.images
    });
    const showHtml = await ejs.renderFile(path.resolve("views/show.ejs"), {
        ...baseLocals,
        currentUser: companySessionUser,
        listing: {
            _id: new mongoose.Types.ObjectId(),
            farmerName: "Pramod",
            wastetype: "Sugarcane Bagasse",
            quantity: 500,
            price: 12,
            location: "Hubli",
            description: "Dry bagasse",
            image: finalizedFive.coverImage,
            createdAt: new Date()
        },
        listingStatus: "ACTIVE",
        galleryImages: finalizedFive.images,
        coverImage: finalizedFive.coverImage,
        isOwner: false,
        visibleContact: { email: null, phone: null },
        existingRequest: null,
        connectionStatus: "none",
        listingOwner: farmerSessionUser,
        similarListings: [],
        matchingCompanies: []
    });
    assert(showHtml.includes("Request to Buy"));
    assert(showHtml.includes("buyRequestPrice"));
    assert(showHtml.includes("buyRequestTotalPreview"));
    assert(showHtml.includes("Protected (shared after request accepted)"));
    assert(!showHtml.includes("9876543210"));

    const showCoHtml = await ejs.renderFile(path.resolve("views/showcompany.ejs"), {
        ...baseLocals,
        currentUser: farmerSessionUser,
        listing: {
            _id: new mongoose.Types.ObjectId(),
            companyName: "GreenBio Industries",
            wastetypeRequired: "Rice Husk",
            requiredQuantity: 1000,
            offeredPrice: 10,
            location: "Hubli",
            contactEmail: "secret@co.com",
            contactPhone: "9988776655",
            description: "Need dry husk"
        },
        isOwner: false,
        visibleContact: { email: null, phone: null },
        similarListings: [],
        matchingFarmers: []
    });
    assert(!showCoHtml.includes("secret@co.com"));
    assert(!showCoHtml.includes("9988776655"));

    await ejs.renderFile(path.resolve("views/index.ejs"), {
        ...baseLocals,
        allListings: [],
        search: "",
        locationFilter: "",
        sort: "newest",
        page: 1,
        totalPages: 1,
        totalCount: 0,
        suggestedListings: []
    });

    await ejs.renderFile(path.resolve("views/indexcompany.ejs"), {
        ...baseLocals,
        allListings: [],
        search: "",
        locationFilter: "",
        sort: "newest",
        page: 1,
        totalPages: 1,
        totalCount: 0
    });

    const cropHtml = await renderLayoutView("views/crop-info.ejs", {
        ...baseLocals,
        result: "## 1. Overview\n**Sugarcane** bagasse is widely used for bioenergy.",
        cropName: "Sugarcane",
        modelName: "openai/gpt-oss-120b",
        isAiConfigured: true
    });
    assert(cropHtml.includes("Insights for: Sugarcane"));

    const errHtml = await renderLayoutView("views/error.ejs", {
        ...baseLocals,
        statusCode: 404,
        title: "Page Not Found",
        message: "Missing page"
    });
    assert(errHtml.includes("Error 404"));

    await renderLayoutView("views/farmer-my-listings.ejs", {
        ...baseLocals,
        listings: [{
            _id: new mongoose.Types.ObjectId(),
            wastetype: "Sugarcane Bagasse",
            quantity: 500,
            price: 12,
            totalValue: 6000,
            location: "Hubli",
            status: "ACTIVE",
            coverUrl: finalizedFive.coverImage,
            imageCount: 5,
            requestCount: 2,
            pendingRequestCount: 1,
            createdAt: new Date()
        }],
        counts: { ALL: 1, ACTIVE: 1, PENDING: 0, RESERVED: 0, SOLD: 0, INACTIVE: 0 },
        statusFilter: "ALL",
        search: "",
        sort: "newest"
    });

    await renderLayoutView("views/listing-requests.ejs", {
        ...baseLocals,
        listing: { _id: new mongoose.Types.ObjectId(), wastetype: "Rice Husk", quantity: 100, price: 8, location: "Hubli", status: "ACTIVE" },
        requests: [{
            _id: new mongoose.Types.ObjectId(),
            senderId: companySessionUser,
            requestedQuantity: 40,
            status: "PENDING",
            createdAt: new Date()
        }]
    });

    await renderLayoutView("views/company-my-requirements.ejs", {
        ...baseLocals,
        currentUser: companySessionUser,
        listings: [],
        counts: { ALL: 0, ACTIVE: 0, INACTIVE: 0, FULFILLED: 0 },
        statusFilter: "ALL",
        search: ""
    });

    await renderLayoutView("views/profile.ejs", {
        ...baseLocals,
        profile: companySessionUser,
        userType: "CompanyLogin",
        listings: [],
        activeListingsCount: 0,
        completedOrdersCount: 2,
        followersCount: 4,
        followingCount: 1,
        isFollowing: false,
        isOwnProfile: false,
        visibleContact: { email: "co@example.com", phone: null },
        joinedDate: new Date(),
        completion: computeProfileCompletion(companySessionUser, "CompanyLogin")
    });

    await renderLayoutView("views/profile-edit.ejs", {
        ...baseLocals,
        userType: "FarmerLogin",
        completion: computeProfileCompletion(farmerSessionUser, "FarmerLogin")
    });

    await renderLayoutView("views/settings.ejs", {
        ...baseLocals,
        userType: "FarmerLogin",
        completion: computeProfileCompletion(farmerSessionUser, "FarmerLogin")
    });

    const reqsHtml = await renderLayoutView("views/requests.ejs", {
        ...baseLocals,
        mode: "incoming",
        requests: [{
            _id: new mongoose.Types.ObjectId(),
            senderId: companySessionUser,
            listingId: { _id: new mongoose.Types.ObjectId(), wastetype: "Rice Husk", quantity: 100, status: "ACTIVE" },
            listingModel: "FarmersListing",
            requestedQuantity: 40,
            status: "PENDING",
            createdAt: new Date()
        }]
    });
    assert(reqsHtml.includes("acceptQty-"));

    await renderLayoutView("views/dashboard.ejs", {
        ...baseLocals,
        incomingRequests: [{
            _id: new mongoose.Types.ObjectId(),
            senderId: companySessionUser,
            listingId: { _id: new mongoose.Types.ObjectId(), wastetype: "Rice Husk", quantity: 100, status: "ACTIVE" },
            listingModel: "FarmersListing",
            requestedQuantity: 40,
            status: "PENDING",
            createdAt: new Date()
        }],
        sentRequests: []
    });

    await renderLayoutView("views/orders.ejs", {
        ...baseLocals,
        orders: [{
            _id: new mongoose.Types.ObjectId(),
            status: "ACCEPTED",
            createdAt: new Date(),
            timeline: [{ status: "ACCEPTED", note: "Request accepted for 40 kg." }],
            requestId: {
                _id: new mongoose.Types.ObjectId(),
                senderId: companySessionUser,
                receiverId: farmerSessionUser,
                listingId: { wastetype: "Rice Husk" },
                acceptedQuantity: 40
            }
        }],
        totalOrders: 1,
        statusFilter: "ALL"
    });

    await ejs.renderFile(path.resolve("views/order.ejs"), {
        ...baseLocals,
        order: {
            _id: new mongoose.Types.ObjectId(),
            status: "ACCEPTED",
            timeline: [{ status: "ACCEPTED", timestamp: new Date(), note: "Request accepted for 40 kg." }],
            requestId: { _id: new mongoose.Types.ObjectId(), acceptedQuantity: 40 }
        }
    });

    await renderLayoutView("views/notifications.ejs", {
        ...baseLocals,
        notifications: [],
        unreadCount: 0
    });

    await renderLayoutView("views/messages-hub.ejs", {
        ...baseLocals,
        threads: [],
        activeThread: null,
        activeMessages: []
    });

    console.log("ALL_MODULE_TESTS_PASSED");
}

runTests().catch((err) => {
    console.error("TEST_FAILED:", err);
    process.exit(1);
});
