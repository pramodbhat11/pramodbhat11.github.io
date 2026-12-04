const assert = require("assert");
const EventEmitter = require("events");
const mongoose = require("mongoose");

const Request = require("../models/Request");
const FarmersListing = require("../models/FarmersListing");
const Order = require("../models/Order");
const Chat = require("../models/Chat");
const Notification = require("../models/Notification");
const aiService = require("../utils/ai");
const { getCanonicalBaseUrl, getSafeRedirectTarget } = require("../utils/appUrl");
const { getGoogleCallbackUrl } = require("../config/passport");
const { CSRF_COOKIE_NAME } = require("../utils/authSession");

function dispatchRouter(router, { method, url, user, body = {}, accept = "application/json" }) {
    return new Promise((resolve, reject) => {
        const req = new EventEmitter();
        req.method = method;
        req.url = url;
        req.originalUrl = url;
        req.path = url.split("?")[0];
        req.headers = {
            accept,
            "content-type": "application/json",
            "x-csrf-token": "test-csrf-token"
        };
        req.get = (name) => req.headers[String(name).toLowerCase()];
        req.accepts = (type) => (accept.includes(type) ? type : false);
        req.cookies = { [CSRF_COOKIE_NAME]: "test-csrf-token" };
        req.session = {
            csrfToken: "test-csrf-token",
            save: (cb) => cb && cb()
        };
        req.flash = () => [];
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
            render(view, locals) {
                resolve({ status: this.statusCode, view, locals });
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
    const otherFarmerId = new mongoose.Types.ObjectId();
    const companyId = new mongoose.Types.ObjectId();
    const otherCompanyId = new mongoose.Types.ObjectId();
    const listingId = new mongoose.Types.ObjectId();

    const farmerUser = {
        _id: farmerId,
        name: "Suresh Patil",
        email: "suresh@example.com",
        isProfileCompleted: true,
        constructor: { modelName: "FarmerLogin" }
    };
    const otherFarmer = {
        _id: otherFarmerId,
        name: "Mahesh",
        email: "mahesh@example.com",
        isProfileCompleted: true,
        constructor: { modelName: "FarmerLogin" }
    };
    const companyUser = {
        _id: companyId,
        companyName: "BioFuel Corp",
        email: "buy@biofuel.com",
        isProfileCompleted: true,
        constructor: { modelName: "CompanyLogin" }
    };
    const otherCompany = {
        _id: otherCompanyId,
        companyName: "Other Corp",
        email: "other@corp.com",
        isProfileCompleted: true,
        constructor: { modelName: "CompanyLogin" }
    };

    const listings = new Map();
    const requests = new Map();
    const orders = new Map();
    const chats = [];
    const notifications = [];

    listings.set(listingId.toString(), {
        _id: listingId,
        farmerId,
        farmerName: farmerUser.name,
        wastetype: "Rice Husk",
        quantity: 400,
        price: 10,
        location: "Davangere",
        status: "ACTIVE"
    });

    const orig = {
        listingFindById: FarmersListing.findById,
        listingFindOneAndUpdate: FarmersListing.findOneAndUpdate,
        listingUpdateOne: FarmersListing.updateOne,
        reqFindOne: Request.findOne,
        reqFindById: Request.findById,
        reqFindOneAndUpdate: Request.findOneAndUpdate,
        reqUpdateOne: Request.updateOne,
        reqSave: Request.prototype.save,
        orderFindOne: Order.findOne,
        orderFindById: Order.findById,
        orderFindOneAndUpdate: Order.findOneAndUpdate,
        orderSave: Order.prototype.save,
        chatCreate: Chat.create,
        chatFind: Chat.find,
        chatUpdateMany: Chat.updateMany,
        notifCreate: Notification.create
    };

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
        if (filter.status && doc.status !== filter.status) return { modifiedCount: 0 };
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
        if (update.$push && update.$push.history) {
            doc.history = doc.history || [];
            doc.history.push(update.$push.history);
        }
        return { modifiedCount: 1 };
    };
    Request.prototype.save = async function () {
        const obj = this.toObject();
        requests.set(String(obj._id), obj);
        return this;
    };

    const attachOrderHelpers = (doc) => ({
        ...doc,
        timeline: [...(doc.timeline || [])],
        save: async function () {
            orders.set(String(this._id), { ...this, requestId: doc.requestId });
            return this;
        }
    });
    Order.findOne = async (query) => {
        for (const o of orders.values()) {
            if (String(o.requestId) === String(query.requestId)) return { ...o };
        }
        return null;
    };
    Order.findById = (id) => {
        const doc = orders.get(String(id));
        return {
            populate: async () => {
                if (!doc) return null;
                const reqDoc = requests.get(String(doc.requestId));
                const populated = attachOrderHelpers(doc);
                populated.requestId = reqDoc ? { ...reqDoc } : null;
                return populated;
            }
        };
    };
    Order.findOneAndUpdate = async (filter, update) => {
        const doc = orders.get(String(filter._id));
        if (!doc) return null;
        if (filter.status && filter.status.$in && !filter.status.$in.includes(doc.status)) return null;
        if (filter.stockReleased && filter.stockReleased.$ne === true && doc.stockReleased === true) return null;
        if (update.$set) Object.assign(doc, update.$set);
        if (update.$push && update.$push.timeline) {
            doc.timeline = doc.timeline || [];
            doc.timeline.push(update.$push.timeline);
        }
        return { ...doc };
    };
    Order.prototype.save = async function () {
        const obj = this.toObject();
        orders.set(String(obj._id), obj);
        return this;
    };

    Chat.create = async (doc) => {
        const created = { _id: new mongoose.Types.ObjectId(), timestamp: new Date(), ...doc };
        chats.push(created);
        return created;
    };
    Chat.find = (query) => ({
        sort: async () => chats.filter((c) => String(c.requestId) === String(query.requestId))
    });
    Chat.updateMany = async () => ({ modifiedCount: 0 });
    Notification.create = async (doc) => {
        notifications.push(doc);
        return doc;
    };

    try {
        const requestRoutes = require("../routes/requestRoutes");
        const orderRoutes = require("../routes/orderRoutes");
        const messageRoutes = require("../routes/messageRoutes");
        const farmerRoutes = require("../routes/farmers");
        const companyRoutes = require("../routes/companies");
        const aiRoutes = require("../routes/aiRoutes");

        // 1. Role separation: Farmer cannot access company-only routes or send buyer purchase requests
        const farmerCoRoute = await dispatchRouter(companyRoutes, {
            method: "GET",
            url: "/companies/new",
            user: farmerUser
        });
        assert.strictEqual(farmerCoRoute.status, 403);

        const companyFarmerRoute = await dispatchRouter(farmerRoutes, {
            method: "GET",
            url: "/farmers/new",
            user: companyUser
        });
        assert.strictEqual(companyFarmerRoute.status, 403);

        const farmerBuyReq = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: "/request/create",
            user: otherFarmer,
            body: {
                receiverId: farmerId.toString(),
                receiverModel: "FarmerLogin",
                listingId: listingId.toString(),
                listingModel: "FarmersListing",
                requestedQuantity: 50
            }
        });
        assert.strictEqual(farmerBuyReq.status, 403);

        // 2. Company sends structured purchase request
        const createRes = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: "/request/create",
            user: companyUser,
            body: {
                receiverId: farmerId.toString(),
                receiverModel: "FarmerLogin",
                listingId: listingId.toString(),
                listingModel: "FarmersListing",
                requestedQuantity: 250,
                offeredPrice: 9.5,
                deliveryLocation: "Harihar Industrial Estate",
                preferredDeliveryDate: "2026-12-20",
                message: "Can pick up with own truck."
            }
        });
        assert.strictEqual(createRes.status, 200);
        const reqId = createRes.body.requestId.toString();
        const savedReq = requests.get(reqId);
        assert.strictEqual(savedReq.requestedQuantity, 250);
        assert.strictEqual(savedReq.offeredPrice, 9.5);
        assert.strictEqual(savedReq.estimatedTotal, 2375);
        assert.strictEqual(savedReq.deliveryLocation, "Harihar Industrial Estate");
        assert.strictEqual(savedReq.history.length, 1);

        // 3. Private messaging privacy: participant can send, outsider gets 403
        const msgOk = await dispatchRouter(messageRoutes, {
            method: "POST",
            url: `/messages/${reqId}`,
            user: companyUser,
            body: { message: "Hello Suresh, confirming pickup slot." }
        });
        assert.strictEqual(msgOk.status, 200);

        const msgIntruder = await dispatchRouter(messageRoutes, {
            method: "POST",
            url: `/messages/${reqId}`,
            user: otherCompany,
            body: { message: "Snooping" }
        });
        assert.strictEqual(msgIntruder.status, 403);

        // 4. Farmer sends counter-offer (400 kg @ Rs 11/kg -> no stock deducted yet)
        const counterRes = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: `/request/${reqId}/status`,
            user: farmerUser,
            body: {
                status: "COUNTER_OFFERED",
                counterQuantity: 400,
                counterPrice: 11,
                counterNote: "Take entire 400 kg lot at 11/kg"
            }
        });
        assert.strictEqual(counterRes.status, 200);
        assert.strictEqual(counterRes.body.status, "COUNTER_OFFERED");
        assert.strictEqual(listings.get(listingId.toString()).quantity, 400);

        // 5. Company accepts counter-offer -> deducts 400 kg, marks SOLD, creates Order
        const acceptCounterRes = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: `/request/${reqId}/status`,
            user: companyUser,
            body: { status: "COUNTER_ACCEPTED" }
        });
        assert.strictEqual(acceptCounterRes.status, 200);
        assert.strictEqual(acceptCounterRes.body.status, "ACCEPTED");
        assert.strictEqual(acceptCounterRes.body.acceptedQuantity, 400);
        assert.strictEqual(acceptCounterRes.body.remainingQuantity, 0);
        assert.strictEqual(acceptCounterRes.body.listingStatus, "SOLD");
        assert.strictEqual(orders.size, 1);
        const orderDoc = Array.from(orders.values())[0];
        assert.strictEqual(orderDoc.quantity, 400);
        assert.strictEqual(orderDoc.totalAmount, 4400);

        // 6. Order transition validation & non-participant guard
        const intruderCancel = await dispatchRouter(orderRoutes, {
            method: "POST",
            url: `/order/${orderDoc._id}/cancel`,
            user: otherCompany,
            body: { reason: "Unauthorized" }
        });
        assert.strictEqual(intruderCancel.status, 403);

        const skipStep = await dispatchRouter(orderRoutes, {
            method: "POST",
            url: `/order/${orderDoc._id}/update`,
            user: farmerUser,
            body: { status: "COMPLETED" }
        });
        assert.strictEqual(skipStep.status, 400);

        // 7. Order cancellation releases 400 kg back and restores ACTIVE status
        const cancelOrderRes = await dispatchRouter(orderRoutes, {
            method: "POST",
            url: `/order/${orderDoc._id}/cancel`,
            user: companyUser,
            body: { reason: "Plant maintenance" }
        });
        assert.strictEqual(cancelOrderRes.status, 200);
        assert.strictEqual(cancelOrderRes.body.status, "CANCELLED");
        assert.strictEqual(cancelOrderRes.body.releasedQuantity, 400);
        assert.strictEqual(listings.get(listingId.toString()).quantity, 400);
        assert.strictEqual(listings.get(listingId.toString()).status, "ACTIVE");

        // Idempotent cancellation check: cannot cancel twice or release stock twice
        const secondCancel = await dispatchRouter(orderRoutes, {
            method: "POST",
            url: `/order/${orderDoc._id}/cancel`,
            user: farmerUser,
            body: {}
        });
        assert.strictEqual(secondCancel.status, 400);
        assert.strictEqual(listings.get(listingId.toString()).quantity, 400);

        // Closed thread blocks new messages
        const closedMsg = await dispatchRouter(messageRoutes, {
            method: "POST",
            url: `/messages/${reqId}`,
            user: companyUser,
            body: { message: "Ping after cancel" }
        });
        assert.strictEqual(closedMsg.status, 400);

        // 8. Company can cancel a PENDING request cleanly
        const createPending = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: "/request/create",
            user: companyUser,
            body: {
                receiverId: farmerId.toString(),
                receiverModel: "FarmerLogin",
                listingId: listingId.toString(),
                listingModel: "FarmersListing",
                requestedQuantity: 100
            }
        });
        assert.strictEqual(createPending.status, 200);
        const pendingId = createPending.body.requestId.toString();

        const cancelPending = await dispatchRouter(requestRoutes, {
            method: "POST",
            url: `/request/${pendingId}/status`,
            user: companyUser,
            body: { status: "CANCELLED" }
        });
        assert.strictEqual(cancelPending.status, 200);
        assert.strictEqual(cancelPending.body.status, "CANCELLED");
        assert.strictEqual(listings.get(listingId.toString()).quantity, 400);

        // 9. Crop AI error handling, model fallback, rate-limit, timeout, and input validation
        const origGroqKey = process.env.GROQ_API_KEY;
        try {
            delete process.env.GROQ_API_KEY;
            await assert.rejects(
                () => aiService.getCropDetails("Sugarcane"),
                (err) => err.code === "AI_NOT_CONFIGURED" && err.status === 503
            );

            process.env.GROQ_API_KEY = "gsk_test_dummy";
            await assert.rejects(
                () => aiService.getCropDetails("123!"),
                (err) => err.code === "INVALID_INPUT" && err.status === 400
            );

            await assert.rejects(
                () => aiService.getCropDetails("Rice", {
                    fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: { message: "Rate limit" } }) })
                }),
                (err) => err.code === "AI_RATE_LIMITED" && err.status === 429
            );

            const fallbackReport = await aiService.getCropDetails("Wheat", {
                model: "deprecated-model",
                fetchImpl: async (_url, opts) => {
                    const body = JSON.parse(opts.body);
                    if (body.model === "deprecated-model") {
                        return { ok: false, status: 404, json: async () => ({ error: { code: "model_not_found" } }) };
                    }
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({ choices: [{ message: { content: "Wheat straw report" } }] })
                    };
                }
            });
            assert.strictEqual(fallbackReport, "Wheat straw report");

            await assert.rejects(
                () => aiService.getCropDetails("Cotton", {
                    fetchImpl: async () => {
                        const err = new Error("aborted");
                        err.name = "AbortError";
                        throw err;
                    }
                }),
                (err) => err.code === "AI_TIMEOUT" && err.status === 504
            );

            const badAiRoute = await dispatchRouter(aiRoutes, {
                method: "POST",
                url: "/crop-info",
                user: farmerUser,
                body: { cropName: "!!!" }
            });
            assert.strictEqual(badAiRoute.status, 400);
        } finally {
            if (origGroqKey === undefined) delete process.env.GROQ_API_KEY;
            else process.env.GROQ_API_KEY = origGroqKey;
        }

        // 10. Production URL, OAuth callbacks, and open-redirect protection
        const prevEnv = process.env.NODE_ENV;
        const prevBase = process.env.APP_BASE_URL;
        try {
            process.env.NODE_ENV = "production";
            process.env.APP_BASE_URL = "https://wastetowealth.me";
            assert.strictEqual(getCanonicalBaseUrl(), "https://wastetowealth.me");
            assert.strictEqual(
                getGoogleCallbackUrl("/auth/google/farmer/callback"),
                "https://wastetowealth.me/auth/google/farmer/callback"
            );
            assert.strictEqual(
                getGoogleCallbackUrl("/auth/google/company/callback"),
                "https://wastetowealth.me/auth/google/company/callback"
            );
            assert.strictEqual(getSafeRedirectTarget({}, "https://evil.example/phish", "/"), "/");
            assert.strictEqual(getSafeRedirectTarget({}, "//evil.example/phish", "/"), "/");
            assert.strictEqual(
                getSafeRedirectTarget({}, "https://www.wastetowealth.me/farmers?search=rice", "/"),
                "/farmers?search=rice"
            );
        } finally {
            process.env.NODE_ENV = prevEnv;
            if (prevBase === undefined) delete process.env.APP_BASE_URL;
            else process.env.APP_BASE_URL = prevBase;
        }

        console.log("ALL_PRODUCTION_READINESS_TESTS_PASSED");
    } finally {
        FarmersListing.findById = orig.listingFindById;
        FarmersListing.findOneAndUpdate = orig.listingFindOneAndUpdate;
        FarmersListing.updateOne = orig.listingUpdateOne;
        Request.findOne = orig.reqFindOne;
        Request.findById = orig.reqFindById;
        Request.findOneAndUpdate = orig.reqFindOneAndUpdate;
        Request.updateOne = orig.reqUpdateOne;
        Request.prototype.save = orig.reqSave;
        Order.findOne = orig.orderFindOne;
        Order.findById = orig.orderFindById;
        Order.findOneAndUpdate = orig.orderFindOneAndUpdate;
        Order.prototype.save = orig.orderSave;
        Chat.create = orig.chatCreate;
        Chat.find = orig.chatFind;
        Chat.updateMany = orig.chatUpdateMany;
        Notification.create = orig.notifCreate;
    }
}

runTests().catch((err) => {
    console.error("PRODUCTION_READINESS_TEST_FAILED:", err);
    process.exit(1);
});
