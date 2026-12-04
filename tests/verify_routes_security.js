const assert = require("assert");
const http = require("http");
const express = require("express");
const session = require("express-session");
const flash = require("connect-flash");
const methodOverride = require("method-override");
const mongoose = require("mongoose");

const FarmersListing = require("../models/FarmersListing");
const RequestModel = require("../models/Request");
const imagekit = require("../utils/imagekit");
const requestCookies = require("../middleware/requestCookies");
const { CSRF_COOKIE_NAME } = require("../utils/authSession");

const FARMER_A_ID = new mongoose.Types.ObjectId();
const FARMER_B_ID = new mongoose.Types.ObjectId();
const COMPANY_ID = new mongoose.Types.ObjectId();
const LISTING_B_ID = new mongoose.Types.ObjectId();
const LISTING_A_ID = new mongoose.Types.ObjectId();

const farmerA = {
    _id: FARMER_A_ID,
    name: "Farmer A",
    email: "farmera@example.com",
    mobileNumber: "9876543210",
    location: "Hubli",
    isProfileCompleted: true,
    constructor: { modelName: "FarmerLogin" }
};

const farmerB = {
    _id: FARMER_B_ID,
    name: "Farmer B",
    email: "farmerb@example.com",
    mobileNumber: "9123456789",
    location: "Belagavi",
    isProfileCompleted: true,
    constructor: { modelName: "FarmerLogin" }
};

const companyUser = {
    _id: COMPANY_ID,
    companyName: "BioMill Pvt Ltd",
    email: "buyer@biomill.com",
    contactNumber: "9000011111",
    isProfileCompleted: true,
    constructor: { modelName: "CompanyLogin" }
};

const validJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
const fakeJpg = Buffer.from("NOT_AN_IMAGE_PAYLOAD_12345");

function buildMultipart(fields, files) {
    const boundary = "----WTWBoundary7MA4YWxkTrZu0gW";
    const parts = [];
    for (const [key, val] of Object.entries(fields)) {
        parts.push(Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${val}\r\n`
        ));
    }
    for (const f of files) {
        parts.push(Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${f.filename}"\r\nContent-Type: ${f.mimetype}\r\n\r\n`
        ));
        parts.push(f.buffer);
        parts.push(Buffer.from("\r\n"));
    }
    parts.push(Buffer.from(`--${boundary}--\r\n`));
    return {
        body: Buffer.concat(parts),
        contentType: `multipart/form-data; boundary=${boundary}`
    };
}

function requestHttp(port, method, path, { headers = {}, body = null } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({
            hostname: "127.0.0.1",
            port,
            path,
            method,
            headers
        }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => {
                resolve({
                    status: res.statusCode,
                    headers: res.headers,
                    text: Buffer.concat(chunks).toString("utf8")
                });
            });
        });
        req.on("error", reject);
        if (body) req.write(body);
        req.end();
    });
}

async function runRouteTests() {
    // Stub DB & ImageKit calls safely in memory
    let activeUser = null;
    const savedListings = new Map();
    const deletedFileIds = [];

    const listingB = {
        _id: LISTING_B_ID,
        farmerId: FARMER_B_ID,
        farmerName: farmerB.name,
        email: farmerB.email,
        wastetype: "Wheat Straw",
        quantity: 300,
        price: 10,
        location: "Belagavi",
        contactPhone: farmerB.mobileNumber,
        image: "https://ik.imagekit.io/demo/b1.jpg",
        coverImage: "https://ik.imagekit.io/demo/b1.jpg",
        images: [{ url: "https://ik.imagekit.io/demo/b1.jpg", fileId: "fid_b1", name: "b1.jpg", isCover: true, order: 0 }],
        status: "ACTIVE"
    };
    const listingA = {
        _id: LISTING_A_ID,
        farmerId: FARMER_A_ID,
        farmerName: farmerA.name,
        email: farmerA.email,
        wastetype: "Sugarcane Bagasse",
        quantity: 400,
        price: 14,
        location: "Hubli",
        contactPhone: farmerA.mobileNumber,
        image: "https://ik.imagekit.io/demo/a1.jpg",
        coverImage: "https://ik.imagekit.io/demo/a1.jpg",
        images: [
            { url: "https://ik.imagekit.io/demo/a1.jpg", fileId: "fid_a1", name: "a1.jpg", isCover: true, order: 0 },
            { url: "https://ik.imagekit.io/demo/a2.jpg", fileId: "fid_a2", name: "a2.jpg", isCover: false, order: 1 }
        ],
        status: "ACTIVE",
        save: async function () { return this; }
    };
    savedListings.set(LISTING_B_ID.toString(), listingB);
    savedListings.set(LISTING_A_ID.toString(), listingA);

    const origFindById = FarmersListing.findById;
    const origFindByIdAndUpdate = FarmersListing.findByIdAndUpdate;
    const origFindByIdAndDelete = FarmersListing.findByIdAndDelete;
    const origSave = FarmersListing.prototype.save;
    const origUploadBuffer = imagekit.uploadImageBuffer;
    const origSafeDelete = imagekit.safeDeleteFile;

    FarmersListing.findById = async (id) => savedListings.get(String(id)) || null;
    FarmersListing.findByIdAndUpdate = async (id, data) => {
        const cur = savedListings.get(String(id));
        if (!cur) return null;
        Object.assign(cur, data);
        return cur;
    };
    FarmersListing.findByIdAndDelete = async (id) => {
        const cur = savedListings.get(String(id));
        savedListings.delete(String(id));
        return cur;
    };
    FarmersListing.prototype.save = async function () {
        savedListings.set(this._id.toString(), this);
        return this;
    };
    let uploadCounter = 0;
    imagekit.uploadImageBuffer = async (file) => {
        uploadCounter += 1;
        return {
            url: `https://ik.imagekit.io/demo/up_${uploadCounter}.jpg`,
            fileId: `fid_up_${uploadCounter}`,
            name: file.originalname,
            mimeType: file.mimetype,
            size: file.buffer.length
        };
    };
    imagekit.safeDeleteFile = async (fileId) => {
        deletedFileIds.push(fileId);
        return true;
    };

    const farmerRoutes = require("../routes/farmers");
    const app = express();
    app.use(express.urlencoded({ extended: true }));
    app.use(express.json());
    app.use(methodOverride("_method"));
    app.use(requestCookies);
    app.use(session({ secret: "test-secret", resave: false, saveUninitialized: true }));
    app.use(flash());
    app.use((req, res, next) => {
        req.user = activeUser;
        req.isAuthenticated = () => Boolean(activeUser);
        req.session.csrfToken = "test-csrf-token";
        req.session.submissionTokens = {
            "farmer-listing": ["sub-tok-1", "sub-tok-2", "sub-tok-3", "sub-tok-4"]
        };
        res.locals.csrfToken = "test-csrf-token";
        next();
    });
    app.use("/", farmerRoutes);

    const server = await new Promise((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const port = server.address().port;

    try {
        // 1. Unauthenticated access blocked
        activeUser = null;
        const unauthRes = await requestHttp(port, "GET", "/farmers/my-listings", {
            headers: { Accept: "application/json" }
        });
        assert.strictEqual(unauthRes.status, 401);

        // 2. Company blocked from creating farmer listing
        activeUser = companyUser;
        const csrfCookieHeader = `${CSRF_COOKIE_NAME}=test-csrf-token`;
        const coRes = await requestHttp(port, "POST", "/farmers", {
            headers: { Accept: "application/json", "X-CSRF-Token": "test-csrf-token", Cookie: csrfCookieHeader }
        });
        assert.strictEqual(coRes.status, 403);

        // 3. Farmer A cannot edit, status-change, or delete Farmer B's listing
        activeUser = farmerA;
        const editOther = await requestHttp(port, "GET", `/farmers/${LISTING_B_ID}/edit`, {
            headers: { Accept: "application/json" }
        });
        assert.strictEqual(editOther.status, 403);

        const statusOther = await requestHttp(port, "POST", `/farmers/${LISTING_B_ID}/status`, {
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
                "X-CSRF-Token": "test-csrf-token",
                Cookie: csrfCookieHeader
            },
            body: JSON.stringify({ status: "INACTIVE" })
        });
        assert.strictEqual(statusOther.status, 403);

        const delOther = await requestHttp(port, "POST", `/farmers/${LISTING_B_ID}?_method=DELETE`, {
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
                "X-CSRF-Token": "test-csrf-token",
                Cookie: csrfCookieHeader
            },
            body: JSON.stringify({})
        });
        assert.strictEqual(delOther.status, 403);

        // 4. Create listing with 1 valid image
        const mp1 = buildMultipart(
            {
                _csrf: "test-csrf-token",
                _submissionToken: "sub-tok-1",
                wastetype: "Rice Husk",
                quantity: "200",
                price: "9",
                location: "Hubli",
                description: "Clean dry husk"
            },
            [{ field: "images", filename: "one.jpg", mimetype: "image/jpeg", buffer: validJpg }]
        );
        const create1 = await requestHttp(port, "POST", "/farmers", {
            headers: {
                Accept: "application/json",
                "X-Requested-With": "XMLHttpRequest",
                Cookie: csrfCookieHeader,
                "Content-Type": mp1.contentType,
                "Content-Length": mp1.body.length
            },
            body: mp1.body
        });
        assert.strictEqual(create1.status, 200);
        const json1 = JSON.parse(create1.text);
        assert.strictEqual(json1.success, true);
        assert.strictEqual(savedListings.get(json1.listingId).images.length, 1);

        // 5. Create listing with 5 valid images & coverIndex=3
        const mp5 = buildMultipart(
            {
                _csrf: "test-csrf-token",
                _submissionToken: "sub-tok-2",
                wastetype: "Sugarcane Bagasse",
                quantity: "500",
                price: "11",
                location: "Dharwad",
                coverIndex: "3"
            },
            Array.from({ length: 5 }, (_, i) => ({
                field: "images",
                filename: `p_${i}.jpg`,
                mimetype: "image/jpeg",
                buffer: validJpg
            }))
        );
        const create5 = await requestHttp(port, "POST", "/farmers", {
            headers: {
                Accept: "application/json",
                "X-Requested-With": "XMLHttpRequest",
                Cookie: csrfCookieHeader,
                "Content-Type": mp5.contentType,
                "Content-Length": mp5.body.length
            },
            body: mp5.body
        });
        assert.strictEqual(create5.status, 200);
        const json5 = JSON.parse(create5.text);
        const created5 = savedListings.get(json5.listingId);
        assert.strictEqual(created5.images.length, 5);
        assert.strictEqual(created5.images[3].isCover, true);
        assert.strictEqual(created5.coverImage, created5.images[3].url);

        // 6. Reject > 5 images
        const mp6 = buildMultipart(
            {
                _csrf: "test-csrf-token",
                _submissionToken: "sub-tok-3",
                wastetype: "Corn Cobs",
                quantity: "100",
                price: "8",
                location: "Hubli"
            },
            Array.from({ length: 6 }, (_, i) => ({
                field: "images",
                filename: `p_${i}.jpg`,
                mimetype: "image/jpeg",
                buffer: validJpg
            }))
        );
        const create6 = await requestHttp(port, "POST", "/farmers", {
            headers: {
                Accept: "application/json",
                "X-Requested-With": "XMLHttpRequest",
                Cookie: csrfCookieHeader,
                "Content-Type": mp6.contentType,
                "Content-Length": mp6.body.length
            },
            body: mp6.body
        });
        assert.strictEqual(create6.status, 400);

        // 7. Reject fake JPG magic bytes
        const mpFake = buildMultipart(
            {
                _csrf: "test-csrf-token",
                _submissionToken: "sub-tok-4",
                wastetype: "Corn Cobs",
                quantity: "100",
                price: "8",
                location: "Hubli"
            },
            [{ field: "images", filename: "evil.jpg", mimetype: "image/jpeg", buffer: fakeJpg }]
        );
        const createFake = await requestHttp(port, "POST", "/farmers", {
            headers: {
                Accept: "application/json",
                "X-Requested-With": "XMLHttpRequest",
                Cookie: csrfCookieHeader,
                "Content-Type": mpFake.contentType,
                "Content-Length": mpFake.body.length
            },
            body: mpFake.body
        });
        assert.strictEqual(createFake.status, 400);

        // 8. Edit listing: remove a1.jpg, keep a2.jpg, add 1 new image, set new image as cover
        const editMp = buildMultipart(
            {
                _csrf: "test-csrf-token",
                wastetype: "Sugarcane Bagasse Updated",
                quantity: "450",
                price: "15",
                location: "Hubli",
                status: "RESERVED",
                imageManifest: JSON.stringify([
                    { kind: "existing", url: "https://ik.imagekit.io/demo/a2.jpg", isCover: false },
                    { kind: "new", fileIndex: 0, isCover: true }
                ])
            },
            [{ field: "images", filename: "new_cover.jpg", mimetype: "image/jpeg", buffer: validJpg }]
        );
        const editRes = await requestHttp(port, "POST", `/farmers/${LISTING_A_ID}?_method=PUT`, {
            headers: {
                Accept: "application/json",
                "X-Requested-With": "XMLHttpRequest",
                Cookie: csrfCookieHeader,
                "Content-Type": editMp.contentType,
                "Content-Length": editMp.body.length
            },
            body: editMp.body
        });
        assert.strictEqual(editRes.status, 200);
        const updatedA = savedListings.get(LISTING_A_ID.toString());
        assert.strictEqual(updatedA.images.length, 2);
        assert.strictEqual(updatedA.images[0].url, "https://ik.imagekit.io/demo/a2.jpg");
        assert.strictEqual(updatedA.images[1].isCover, true);
        assert.strictEqual(updatedA.status, "RESERVED");
        assert(deletedFileIds.includes("fid_a1"), "Removed image fid_a1 should be safely deleted");
        assert(!deletedFileIds.includes("fid_a2"), "Kept image fid_a2 must not be deleted");

        console.log("ALL_ROUTE_SECURITY_TESTS_PASSED");
    } finally {
        server.close();
        FarmersListing.findById = origFindById;
        FarmersListing.findByIdAndUpdate = origFindByIdAndUpdate;
        FarmersListing.findByIdAndDelete = origFindByIdAndDelete;
        FarmersListing.prototype.save = origSave;
        imagekit.uploadImageBuffer = origUploadBuffer;
        imagekit.safeDeleteFile = origSafeDelete;
    }
}

runRouteTests().catch((err) => {
    console.error("ROUTE_TEST_FAILED:", err);
    process.exit(1);
});
