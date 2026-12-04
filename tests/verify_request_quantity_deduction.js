const assert = require("assert");
const EventEmitter = require("events");
const mongoose = require("mongoose");

const Request = require("../models/Request");
const FarmersListing = require("../models/FarmersListing");
const Order = require("../models/Order");
const Notification = require("../models/Notification");
const { CSRF_COOKIE_NAME } = require("../utils/authSession");

function dispatchRouter(router, { method, url, user, body = {} }) {
    return new Promise((resolve, reject) => {
        const req = new EventEmitter();
        req.method = method;
        req.url = url;
        req.originalUrl = url;
        req.path = url;
        req.headers = {
            accept: "application/json",
            "content-type": "application/json",
            "x-csrf-token": "test-csrf-token"
        };
        req.get = (name) => req.headers[String(name).toLowerCase()];
        req.accepts = (type) => (type === "json" ? "json" : false);
        req.cookies = { [CSRF_COOKIE_NAME]: "test-csrf-token" };
        req.session = { csrfToken: "test-csrf-token" };
        req.user = user;
        req.isAuthenticated = () => Boolean(user);
        req.body = body;
        req.params = {};
        req.query = {};

        const res = {
            statusCode: 200,
            headers: {},
            setHeader(name, value) {
                this.headers[name.toLowerCase()] = value;
            },
            getHeader(name) {
                return this.headers[name.toLowerCase()];
            },
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(payload) {
                resolve({ status: this.statusCode, body: payload });
                return this;
            },
            send(payload) {
                resolve({ status: this.statusCode, body: payload });
                return this;
            },
            redirect(target) {
                resolve({ status: this.statusCode, redirect: target });
                return this;
            }
        };

        router.handle(req, res, (err) => {
            if (err) reject(err);
            else resolve({ status: 404, body: { error: "Not matched" } });
        });
    });
}

async function runTests() {
    const farmerId = new mongoose.Types.ObjectId();
    const buyer1Id = new mongoose.Types.ObjectId();
    const buyer2Id = new mongoose.Types.ObjectId();
    const listingId = new mongoose.Types.ObjectId();

    const farmerUser = {
        _id: farmerId,
        name: "Ramesh Gowda",
        email: "ramesh@example.com",
        isProfileCompleted: true,
        constructor: { modelName: "FarmerLogin" }
    };
    const buyer1 = {
        _id: buyer1Id,
        companyName: "GreenEnergy Ltd",
        email: "buyer1@example.com",
        isProfileCompleted: true,
        constructor: { modelName: "CompanyLogin" }
    };
    const buyer2 = {
        _id: buyer2Id,
        companyName: "EcoPulp Co",
        email: "buyer2@example.com",
        isProfileCompleted: true,
        constructor: { modelName: "CompanyLogin" }
    };

    const listings = new Map();
    const requests = new Map();
    const orders = [];
    const notifications = [];

    listings.set(listingId.toString(), {
        _id: listingId,
        farmerId,
        farmerName: farmerUser.name,
        wastetype: "Sugarcane Bagasse",
        quantity: 500,
        price: 12,
        location: "Mandya",
        status: "ACTIVE"
    });

    const origListingFindById = FarmersListing.findById;
    const origListingFindOneAndUpdate = FarmersListing.findOneAndUpdate;
    const origListingUpdateOne = FarmersListing.updateOne;
    const origReqFindOne = Request.findOne;
    const origReqFindById = Request.findById;
    const origReqFindOneAndUpdate = Request.findOneAndUpdate;
    const origReqUpdateOne = Request.updateOne;
    const origReqSave = Request.prototype.save;
    const origOrderFindOne = Order.findOne;
    const origOrderSave = Order.prototype.save;
    const origNotifCreate = Notification.create;

    FarmersListing.findById = async (id) => {
        const doc = listings.get(String(id));
        return doc ? { ...doc } : null;
    };
    FarmersListing.findOneAndUpdate = async (filter, update) => {
        const doc = listings.get(String(filter._id));
        if (!doc) return null;
        if (filter.quantity && filter.quantity.$gte !== undefined && doc.quantity < filter.quantity.$gte) {
            return null;
        }
        if (update.$inc && typeof update.$inc.quantity === "number") {
            doc.quantity += update.$inc.quantity;
        }
        return { ...doc };
    };
    FarmersListing.updateOne = async (filter, update) => {
        const doc = listings.get(String(filter._id));
        if (!doc) return { modifiedCount: 0 };
        if (update.$set) Object.assign(doc, update.$set);
        return { modifiedCount: 1 };
    };

    Request.findOne = async (query) => {
        for (const r of requests.values()) {
            const matchSender = !query.senderId || String(r.senderId) === String(query.senderId);
            const matchReceiver = !query.receiverId || String(r.receiverId) === String(query.receiverId);
            const matchListing = !query.listingId || String(r.listingId) === String(query.listingId);
            const matchStatus = !query.status || (query.status.$in ? query.status.$in.includes(r.status) : r.status === query.status);
            if (matchSender && matchReceiver && matchListing && matchStatus) {
                return { ...r };
            }
        }
        return null;
    };
    Request.findById = async (id) => {
        const doc = requests.get(String(id));
        return doc ? { ...doc } : null;
    };
    Request.findOneAndUpdate = async (filter, update) => {
        const doc = requests.get(String(filter._id));
        if (!doc) return null;
        if (filter.receiverId && String(doc.receiverId) !== String(filter.receiverId)) return null;
        if (filter.senderId && String(doc.senderId) !== String(filter.senderId)) return null;
        if (filter.status) {
            if (filter.status.$in && !filter.status.$in.includes(doc.status)) return null;
            if (typeof filter.status === "string" && doc.status !== filter.status) return null;
        }
        if (update.$set) Object.assign(doc, update.$set);
        if (update.$push && update.$push.history) {
            doc.history = doc.history || [];
            doc.history.push(update.$push.history);
        }
        return { ...doc };
    };
    Request.updateOne = async (filter, update) => {
        const doc = requests.get(String(filter._id));
        if (!doc) return { modifiedCount: 0 };
        if (filter.status && doc.status !== filter.status) return { modifiedCount: 0 };
        if (update.$set) Object.assign(doc, update.$set);
        if (update.$unset) {
            for (const key of Object.keys(update.$unset)) delete doc[key];
        }
        return { modifiedCount: 1 };
    };
    Request.prototype.save = async function () {
        const obj = this.toObject();
        requests.set(String(obj._id), obj);
        return this;
    };

    Order.findOne = async (query) => orders.find((o) => String(o.requestId) === String(query.requestId)) || null;
    Order.prototype.save = async function () {
        orders.push(this.toObject());
        return this;
    };
    Notification.create = async (doc) => {
        notifications.push(doc);
        return doc;
    };

    try {
        const requestRoutes = require("../routes/requestRoutes");

        // 1. Reject request exceeding available quantity (600 > 500)
        const tooBig = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: "/request/create",
            user: buyer1,
            body: {
                receiverId: farmerId.toString(),
                receiverModel: "FarmerLogin",
                listingId: listingId.toString(),
                listingModel: "FarmersListing",
                requestedQuantity: 600,
                message: "Need 600 kg"
            }
        });
        assert.strictEqual(tooBig.status, 400);

        // 2. Buyer 1 creates valid request for 200 kg
        const create1 = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: "/request/create",
            user: buyer1,
            body: {
                receiverId: farmerId.toString(),
                receiverModel: "FarmerLogin",
                listingId: listingId.toString(),
                listingModel: "FarmersListing",
                requestedQuantity: 200,
                message: "Need 200 kg"
            }
        });
        assert.strictEqual(create1.status, 200);
        assert.strictEqual(create1.body.success, true);
        const req1Id = create1.body.requestId.toString();
        assert.strictEqual(requests.get(req1Id).requestedQuantity, 200);

        // 3. Farmer accepts 150 kg (partial acceptance of buyer1's 200 kg request)
        const accept1 = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: `/request/${req1Id}/status`,
            user: farmerUser,
            body: { status: "ACCEPTED", acceptedQuantity: 150 }
        });
        assert.strictEqual(accept1.status, 200);
        assert.strictEqual(accept1.body.success, true);
        assert.strictEqual(accept1.body.acceptedQuantity, 150);
        assert.strictEqual(accept1.body.remainingQuantity, 350);
        assert.strictEqual(listings.get(listingId.toString()).quantity, 350);
        assert.strictEqual(listings.get(listingId.toString()).status, "ACTIVE");
        assert.strictEqual(requests.get(req1Id).acceptedQuantity, 150);
        assert.strictEqual(orders.length, 1);

        // 4. Double-accept guard: accepting same request again fails and does NOT deduct again
        const doubleAccept = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: `/request/${req1Id}/status`,
            user: farmerUser,
            body: { status: "ACCEPTED", acceptedQuantity: 150 }
        });
        assert.strictEqual(doubleAccept.status, 400);
        assert.strictEqual(listings.get(listingId.toString()).quantity, 350);

        // 5. Buyer 2 requests 400 kg (exceeds remaining 350 kg -> rejected at create)
        const tooBigAfterPartial = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: "/request/create",
            user: buyer2,
            body: {
                receiverId: farmerId.toString(),
                receiverModel: "FarmerLogin",
                listingId: listingId.toString(),
                listingModel: "FarmersListing",
                requestedQuantity: 400
            }
        });
        assert.strictEqual(tooBigAfterPartial.status, 400);

        // 6. Buyer 2 requests remaining 350 kg; try accepting 360 kg (exceeds 350 -> 400 error, stays PENDING)
        const create2 = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: "/request/create",
            user: buyer2,
            body: {
                receiverId: farmerId.toString(),
                receiverModel: "FarmerLogin",
                listingId: listingId.toString(),
                listingModel: "FarmersListing",
                requestedQuantity: 350
            }
        });
        assert.strictEqual(create2.status, 200);
        const req2Id = create2.body.requestId.toString();

        const overAccept = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: `/request/${req2Id}/status`,
            user: farmerUser,
            body: { status: "ACCEPTED", acceptedQuantity: 360 }
        });
        assert.strictEqual(overAccept.status, 400);
        assert.strictEqual(listings.get(listingId.toString()).quantity, 350);
        assert.strictEqual(requests.get(req2Id).status, "PENDING");

        // 6b. Rejecting a request leaves listing quantity untouched
        const create3 = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: "/request/create",
            user: buyer1,
            body: {
                receiverId: farmerId.toString(),
                receiverModel: "FarmerLogin",
                listingId: listingId.toString(),
                listingModel: "FarmersListing",
                requestedQuantity: 50
            }
        });
        assert.strictEqual(create3.status, 200);
        const req3Id = create3.body.requestId.toString();
        const reject3 = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: `/request/${req3Id}/status`,
            user: farmerUser,
            body: { status: "REJECTED" }
        });
        assert.strictEqual(reject3.status, 200);
        assert.strictEqual(reject3.body.status, "REJECTED");
        assert.strictEqual(listings.get(listingId.toString()).quantity, 350);

        // 7. Farmer accepts buyer 2's 350 kg using default requestedQuantity -> listing drops to 0 and SOLD
        const accept2 = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: `/request/${req2Id}/status`,
            user: farmerUser,
            body: { status: "ACCEPTED" }
        });
        assert.strictEqual(accept2.status, 200);
        assert.strictEqual(accept2.body.acceptedQuantity, 350);
        assert.strictEqual(accept2.body.remainingQuantity, 0);
        assert.strictEqual(accept2.body.listingStatus, "SOLD");
        assert.strictEqual(listings.get(listingId.toString()).quantity, 0);
        assert.strictEqual(listings.get(listingId.toString()).status, "SOLD");
        assert.strictEqual(orders.length, 2);

        // 6. New request on SOLD/0-kg listing is rejected
        const afterSold = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: "/request/create",
            user: buyer1,
            body: {
                receiverId: farmerId.toString(),
                receiverModel: "FarmerLogin",
                listingId: listingId.toString(),
                listingModel: "FarmersListing",
                requestedQuantity: 10
            }
        });
        assert.strictEqual(afterSold.status, 400);

        console.log("ALL_REQUEST_QUANTITY_DEDUCTION_TESTS_PASSED");
    } finally {
        FarmersListing.findById = origListingFindById;
        FarmersListing.findOneAndUpdate = origListingFindOneAndUpdate;
        FarmersListing.updateOne = origListingUpdateOne;
        Request.findOne = origReqFindOne;
        Request.findById = origReqFindById;
        Request.findOneAndUpdate = origReqFindOneAndUpdate;
        Request.updateOne = origReqUpdateOne;
        Request.prototype.save = origReqSave;
        Order.findOne = origOrderFindOne;
        Order.prototype.save = origOrderSave;
        Notification.create = origNotifCreate;
    }
}

runTests().catch((err) => {
    console.error("REQUEST_DEDUCTION_TEST_FAILED:", err);
    process.exit(1);
});
