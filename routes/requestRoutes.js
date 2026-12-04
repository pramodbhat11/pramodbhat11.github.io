const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const Request = require("../models/Request");
const FarmersListing = require("../models/FarmersListing");
const CompanyListing = require("../models/CompanyListing");
const Order = require("../models/Order");
const { isLoggedIn } = require("../middleware");
const { requireCsrf } = require("../middleware/csrf");
const { createNotification } = require("../utils/notifications");

function roundQuantity(value) {
    return Math.round(Number(value) * 100) / 100;
}

function getModelName(user) {
    if (user && user.constructor && user.constructor.modelName) {
        return user.constructor.modelName;
    }
    if (user && user.companyName) return "CompanyLogin";
    return "FarmerLogin";
}

async function createOrderForAcceptedRequest(request, { acceptedQty, finalPrice, deliveryLocation, preferredDeliveryDate }) {
    try {
        const existingOrder = await Order.findOne({ requestId: request._id });
        if (existingOrder) return existingOrder;

        const qty = acceptedQty || request.acceptedQuantity || request.requestedQuantity || null;
        const pricePerKg = finalPrice !== undefined && finalPrice !== null
            ? roundQuantity(finalPrice)
            : (request.offeredPrice !== undefined ? roundQuantity(request.offeredPrice) : undefined);
        const totalAmount = qty && pricePerKg !== undefined ? roundQuantity(qty * pricePerKg) : request.estimatedTotal;

        const newOrder = new Order({
            requestId: request._id,
            quantity: qty || undefined,
            pricePerKg,
            totalAmount,
            deliveryLocation: deliveryLocation || request.deliveryLocation || undefined,
            preferredDeliveryDate: preferredDeliveryDate || request.preferredDeliveryDate || undefined,
            listingTitle: request.listingSnapshot && request.listingSnapshot.title ? request.listingSnapshot.title : undefined,
            status: "ACCEPTED",
            timeline: [{
                status: "ACCEPTED",
                note: qty ? `Request accepted for ${qty} kg.` : "Request accepted."
            }]
        });
        await newOrder.save();
        return newOrder;
    } catch (err) {
        console.error("Order Creation Error:", err);
        return null;
    }
}

async function acceptWithFarmerStockDeduction({
    request,
    expectedStatus,
    actorId,
    actorField,
    qtyToDeduct,
    extraSet = {},
    historyEntry
}) {
    const isFarmerListingRequest = Boolean(
        request.listingId && (!request.listingModel || request.listingModel === "FarmersListing")
    );

    if (!isFarmerListingRequest) {
        const claimed = await Request.findOneAndUpdate(
            { _id: request._id, [actorField]: actorId, status: expectedStatus },
            {
                $set: { status: "ACCEPTED", ...extraSet },
                $push: { history: historyEntry }
            },
            { new: true }
        );
        if (!claimed) {
            return { errorStatus: 409, error: "This request has already been processed." };
        }
        return { claimed, updatedListing: null };
    }

    const listing = await FarmersListing.findById(request.listingId);
    if (!listing) {
        return { errorStatus: 404, error: "Associated listing not found." };
    }
    if (listing.status === "SOLD" || listing.status === "INACTIVE") {
        return {
            errorStatus: 400,
            error: `Cannot accept request: listing is currently ${listing.status.toLowerCase()}.`
        };
    }

    const acceptedQty = roundQuantity(qtyToDeduct);
    if (!Number.isFinite(acceptedQty) || acceptedQty <= 0) {
        return { errorStatus: 400, error: "Accepted quantity must be greater than 0 kg." };
    }
    if (acceptedQty > Number(listing.quantity)) {
        return {
            errorStatus: 400,
            error: `Accepted quantity (${acceptedQty} kg) exceeds available listing quantity (${listing.quantity} kg).`
        };
    }

    const claimed = await Request.findOneAndUpdate(
        { _id: request._id, [actorField]: actorId, status: expectedStatus },
        {
            $set: { status: "ACCEPTED", acceptedQuantity: acceptedQty, ...extraSet },
            $push: { history: historyEntry }
        },
        { new: true }
    );
    if (!claimed) {
        return { errorStatus: 409, error: "This request has already been processed." };
    }

    const updatedListing = await FarmersListing.findOneAndUpdate(
        { _id: listing._id, quantity: { $gte: acceptedQty } },
        { $inc: { quantity: -acceptedQty } },
        { new: true }
    );
    if (!updatedListing) {
        await Request.updateOne(
            { _id: claimed._id, status: "ACCEPTED" },
            { $set: { status: expectedStatus }, $unset: { acceptedQuantity: "" } }
        );
        return { errorStatus: 400, error: "Insufficient remaining quantity on this listing." };
    }

    const remainingQty = Math.max(0, roundQuantity(updatedListing.quantity));
    const listingPatch = {};
    if (remainingQty !== updatedListing.quantity) {
        listingPatch.quantity = remainingQty;
    }
    if (remainingQty === 0 && updatedListing.status !== "SOLD") {
        listingPatch.status = "SOLD";
    }
    if (Object.keys(listingPatch).length > 0) {
        await FarmersListing.updateOne({ _id: updatedListing._id }, { $set: listingPatch });
        Object.assign(updatedListing, listingPatch);
    }

    return { claimed, updatedListing, acceptedQty };
}

// Middleware to check if user is logged in (JSON)
const checkAuth = (req, res, next) => {
    if (!req.isAuthenticated() || !req.user) {
        return res.status(401).json({ success: false, error: "Please login to send requests" });
    }
    if (req.user.isProfileCompleted === false) {
        return res.status(403).json({ success: false, error: "Please complete your profile first" });
    }
    next();
};

// --- API Endpoints for Ajax/Fetch calls ---

// 1. Send Request
router.post("/request/create", checkAuth, requireCsrf, async (req, res) => {
    try {
        const {
            receiverId,
            receiverModel,
            listingId,
            listingModel,
            message,
            requestedQuantity,
            quantity,
            offeredPrice,
            deliveryLocation,
            preferredDeliveryDate
        } = req.body;

        if (!mongoose.isValidObjectId(receiverId) || (receiverModel && receiverModel !== "FarmerLogin" && receiverModel !== "CompanyLogin")) {
            return res.status(400).json({ success: false, error: "Invalid request recipient." });
        }
        if (listingId && !mongoose.isValidObjectId(listingId)) {
            return res.status(400).json({ success: false, error: "Invalid listing reference." });
        }

        const senderId = req.user._id;
        const senderModel = getModelName(req.user);

        // Prevent self-request
        if (senderId.toString() === receiverId.toString()) {
            return res.status(400).json({ success: false, error: "Cannot send request to yourself" });
        }

        // Enforce role separation for Farmer listing purchase requests
        if (listingId && listingModel !== "CompanyListing" && senderModel !== "CompanyLogin") {
            return res.status(403).json({
                success: false,
                error: "Only registered company accounts can send purchase requests for farmer listings."
            });
        }

        let listingDoc = null;
        let parsedRequestedQty;
        let parsedOfferedPrice;
        let estimatedTotal;
        let listingSnapshot;
        const rawQty = requestedQuantity !== undefined ? requestedQuantity : quantity;

        if (listingId) {
            if (listingModel === "CompanyListing") {
                listingDoc = await CompanyListing.findById(listingId);
                if (!listingDoc || (listingDoc.status && listingDoc.status !== "ACTIVE")) {
                    return res.status(400).json({ success: false, error: "This company requirement is no longer active." });
                }
                listingSnapshot = {
                    title: listingDoc.wastetypeRequired,
                    pricePerKg: listingDoc.offeredPrice,
                    location: listingDoc.location
                };
            } else {
                listingDoc = await FarmersListing.findById(listingId);
                if (!listingDoc) {
                    return res.status(404).json({ success: false, error: "Listing not found." });
                }
                if (listingDoc.status === "INACTIVE" || listingDoc.status === "SOLD") {
                    return res.status(400).json({ success: false, error: "This listing is currently unavailable." });
                }
                if (Number(listingDoc.quantity) <= 0) {
                    return res.status(400).json({ success: false, error: "This listing has no remaining quantity available." });
                }
                if (rawQty !== undefined && rawQty !== null && String(rawQty).trim() !== "") {
                    const qty = roundQuantity(rawQty);
                    if (!Number.isFinite(qty) || qty <= 0) {
                        return res.status(400).json({ success: false, error: "Please enter a valid requested quantity greater than 0 kg." });
                    }
                    if (qty > Number(listingDoc.quantity)) {
                        return res.status(400).json({
                            success: false,
                            error: `Requested quantity (${qty} kg) cannot exceed available quantity (${listingDoc.quantity} kg).`
                        });
                    }
                    parsedRequestedQty = qty;
                }

                if (offeredPrice !== undefined && offeredPrice !== null && String(offeredPrice).trim() !== "") {
                    const priceNum = roundQuantity(offeredPrice);
                    if (!Number.isFinite(priceNum) || priceNum < 0) {
                        return res.status(400).json({ success: false, error: "Offered price per kg cannot be negative." });
                    }
                    parsedOfferedPrice = priceNum;
                } else if (Number.isFinite(Number(listingDoc.price))) {
                    parsedOfferedPrice = roundQuantity(listingDoc.price);
                }

                if (parsedRequestedQty && parsedOfferedPrice !== undefined) {
                    estimatedTotal = roundQuantity(parsedRequestedQty * parsedOfferedPrice);
                }

                listingSnapshot = {
                    title: listingDoc.wastetype,
                    pricePerKg: listingDoc.price,
                    location: listingDoc.location
                };
            }
        }

        let parsedDeliveryDate;
        if (preferredDeliveryDate !== undefined && preferredDeliveryDate !== null && String(preferredDeliveryDate).trim() !== "") {
            const dt = new Date(preferredDeliveryDate);
            if (Number.isNaN(dt.getTime())) {
                return res.status(400).json({ success: false, error: "Please provide a valid preferred delivery date." });
            }
            parsedDeliveryDate = dt;
        }
        const safeDeliveryLoc = typeof deliveryLocation === "string" && deliveryLocation.trim()
            ? deliveryLocation.trim().slice(0, 300)
            : undefined;

        const query = {
            senderId,
            receiverId,
            status: { $in: ["PENDING", "COUNTER_OFFERED"] }
        };

        if (listingId) {
            query.listingId = listingId;
        } else {
            query.listingId = { $exists: false };
        }

        const existingRequest = await Request.findOne(query);
        if (existingRequest) {
            return res.status(400).json({ success: false, error: "An active purchase request already exists for this interaction." });
        }

        const safeMessage = typeof message === "string" ? message.trim().slice(0, 500) : "";
        const newRequest = new Request({
            senderId,
            senderModel,
            receiverId,
            receiverModel,
            listingId,
            listingModel,
            requestedQuantity: parsedRequestedQty,
            offeredPrice: parsedOfferedPrice,
            estimatedTotal,
            deliveryLocation: safeDeliveryLoc,
            preferredDeliveryDate: parsedDeliveryDate,
            listingSnapshot,
            message: safeMessage,
            history: [{
                actorRole: senderModel === "CompanyLogin" ? "company" : "farmer",
                action: "CREATED",
                quantity: parsedRequestedQty,
                pricePerKg: parsedOfferedPrice,
                note: safeMessage || "Purchase request submitted.",
                timestamp: new Date()
            }]
        });

        await newRequest.save();

        const senderLabel = req.user.companyName || req.user.name || "A user";
        const listingLabel = listingDoc ? (listingDoc.wastetype || listingDoc.wastetypeRequired || "your listing") : "your profile";
        const qtyLabel = parsedRequestedQty ? `${parsedRequestedQty} kg of ` : "";
        const priceLabel = parsedOfferedPrice !== undefined ? ` at ₹${parsedOfferedPrice}/kg` : "";
        await createNotification({
            userId: receiverId,
            userModel: receiverModel,
            type: "REQUEST_RECEIVED",
            message: `${senderLabel} sent a purchase request for ${qtyLabel}${listingLabel}${priceLabel}.`,
            relatedId: newRequest._id,
            relatedModel: "Request",
            link: listingDoc && listingModel !== "CompanyListing" ? `/farmers/${listingDoc._id}/requests` : "/requests",
            sendEmail: true,
            emailSubject: `New Purchase Request for ${listingLabel} - WasteToWealth`
        });

        res.json({ success: true, message: "Request sent successfully!", requestId: newRequest._id });

    } catch (error) {
        console.error("Create Request Error:", error);
        res.status(500).json({ success: false, error: "Server error" });
    }
});

// 2. Update Request Status (Accept / Reject / Counter-offer / Respond to Counter-offer / Cancel)
const ALLOWED_STATUS_ACTIONS = new Set([
    "ACCEPTED",
    "REJECTED",
    "COUNTER_OFFERED",
    "COUNTER_ACCEPTED",
    "COUNTER_DECLINED",
    "CANCELLED"
]);

router.post("/request/:id/status", checkAuth, requireCsrf, async (req, res) => {
    try {
        const { status } = req.body;
        if (!ALLOWED_STATUS_ACTIONS.has(status)) {
            return res.status(400).json({ success: false, error: "Invalid request status action." });
        }
        const requestId = req.params.id;
        if (!mongoose.isValidObjectId(requestId)) {
            return res.status(400).json({ success: false, error: "Invalid request ID." });
        }
        const userId = req.user._id;
        const request = await Request.findById(requestId);
        if (!request) {
            return res.status(404).json({ success: false, error: "Request not found" });
        }

        const isReceiver = request.receiverId.toString() === userId.toString();
        const isSender = request.senderId.toString() === userId.toString();
        if (!isReceiver && !isSender) {
            return res.status(403).json({ success: false, error: "Unauthorized: You are not part of this request." });
        }

        // --- SENDER (COMPANY) ACTIONS ---
        if (status === "CANCELLED") {
            if (!isSender) {
                return res.status(403).json({ success: false, error: "Only the buyer who sent this request can cancel it." });
            }
            if (request.status !== "PENDING" && request.status !== "COUNTER_OFFERED") {
                return res.status(400).json({
                    success: false,
                    error: `Cannot cancel a request that is already ${request.status.toLowerCase()}.`
                });
            }
            const cancelled = await Request.findOneAndUpdate(
                { _id: request._id, senderId: userId, status: { $in: ["PENDING", "COUNTER_OFFERED"] } },
                {
                    $set: { status: "CANCELLED" },
                    $push: {
                        history: {
                            actorRole: request.senderModel === "CompanyLogin" ? "company" : "farmer",
                            action: "CANCELLED",
                            note: "Request cancelled by buyer.",
                            timestamp: new Date()
                        }
                    }
                },
                { new: true }
            );
            if (!cancelled) {
                return res.status(409).json({ success: false, error: "This request has already been processed." });
            }

            const senderLabel = req.user.companyName || req.user.name || "The buyer";
            await createNotification({
                userId: request.receiverId,
                userModel: request.receiverModel,
                type: "REQUEST_CANCELLED",
                message: `${senderLabel} cancelled their purchase request.`,
                relatedId: request._id,
                relatedModel: "Request",
                link: "/requests",
                sendEmail: true
            });

            return res.json({ success: true, status: "CANCELLED" });
        }

        if (status === "COUNTER_ACCEPTED" || status === "COUNTER_DECLINED") {
            if (!isSender) {
                return res.status(403).json({ success: false, error: "Only the buyer can respond to a counter-offer." });
            }
            if (request.status !== "COUNTER_OFFERED" || !request.counterOffer || !request.counterOffer.quantity) {
                return res.status(400).json({ success: false, error: "No active counter-offer found to respond to." });
            }

            const senderLabel = req.user.companyName || req.user.name || "The buyer";

            if (status === "COUNTER_DECLINED") {
                const declined = await Request.findOneAndUpdate(
                    { _id: request._id, senderId: userId, status: "COUNTER_OFFERED" },
                    {
                        $set: { status: "REJECTED" },
                        $push: {
                            history: {
                                actorRole: request.senderModel === "CompanyLogin" ? "company" : "farmer",
                                action: "COUNTER_DECLINED",
                                quantity: request.counterOffer.quantity,
                                pricePerKg: request.counterOffer.pricePerKg,
                                note: "Counter-offer declined by buyer.",
                                timestamp: new Date()
                            }
                        }
                    },
                    { new: true }
                );
                if (!declined) {
                    return res.status(409).json({ success: false, error: "This counter-offer has already been processed." });
                }

                await createNotification({
                    userId: request.receiverId,
                    userModel: request.receiverModel,
                    type: "COUNTER_DECLINED",
                    message: `${senderLabel} declined your counter-offer.`,
                    relatedId: request._id,
                    relatedModel: "Request",
                    link: "/requests",
                    sendEmail: true
                });

                return res.json({ success: true, status: "REJECTED" });
            }

            // COUNTER_ACCEPTED -> re-validate stock & deduct atomically
            const counterQty = roundQuantity(request.counterOffer.quantity);
            const counterPrice = request.counterOffer.pricePerKg;
            const counterTotal = counterPrice !== undefined ? roundQuantity(counterQty * counterPrice) : request.estimatedTotal;

            const result = await acceptWithFarmerStockDeduction({
                request,
                expectedStatus: "COUNTER_OFFERED",
                actorId: userId,
                actorField: "senderId",
                qtyToDeduct: counterQty,
                extraSet: {
                    offeredPrice: counterPrice,
                    estimatedTotal: counterTotal
                },
                historyEntry: {
                    actorRole: request.senderModel === "CompanyLogin" ? "company" : "farmer",
                    action: "COUNTER_ACCEPTED",
                    quantity: counterQty,
                    pricePerKg: counterPrice,
                    note: `Counter-offer accepted for ${counterQty} kg${counterPrice !== undefined ? ` at ₹${counterPrice}/kg` : ""}.`,
                    timestamp: new Date()
                }
            });

            if (result.error) {
                return res.status(result.errorStatus).json({ success: false, error: result.error });
            }

            await createOrderForAcceptedRequest(result.claimed, {
                acceptedQty: result.acceptedQty || counterQty,
                finalPrice: counterPrice
            });

            await createNotification({
                userId: request.receiverId,
                userModel: request.receiverModel,
                type: "COUNTER_ACCEPTED",
                message: `${senderLabel} accepted your counter-offer for ${counterQty} kg! Order created.`,
                relatedId: request._id,
                relatedModel: "Request",
                link: `/order/${request._id}`,
                sendEmail: true,
                emailSubject: "Counter-Offer Accepted & Order Created - WasteToWealth"
            });

            return res.json({
                success: true,
                status: "ACCEPTED",
                acceptedQuantity: result.acceptedQty || counterQty,
                remainingQuantity: result.updatedListing ? result.updatedListing.quantity : null,
                listingStatus: result.updatedListing ? result.updatedListing.status : null
            });
        }

        // --- RECEIVER (FARMER) ACTIONS ---
        if (!isReceiver) {
            return res.status(403).json({ success: false, error: "Unauthorized: Only the seller can perform this action." });
        }

        if (status === "COUNTER_OFFERED") {
            if (request.status !== "PENDING" && request.status !== "COUNTER_OFFERED") {
                return res.status(400).json({
                    success: false,
                    error: `Cannot counter-offer a request that is ${request.status.toLowerCase()}.`
                });
            }

            const rawCounterQty = req.body.counterQuantity !== undefined && req.body.counterQuantity !== ""
                ? req.body.counterQuantity
                : request.requestedQuantity;
            const counterQty = roundQuantity(rawCounterQty);
            if (!Number.isFinite(counterQty) || counterQty <= 0) {
                return res.status(400).json({ success: false, error: "Counter-offer quantity must be greater than 0 kg." });
            }

            const isFarmerListing = Boolean(request.listingId && (!request.listingModel || request.listingModel === "FarmersListing"));
            let listing = null;
            if (isFarmerListing) {
                listing = await FarmersListing.findById(request.listingId);
                if (!listing || listing.status === "SOLD" || listing.status === "INACTIVE") {
                    return res.status(400).json({ success: false, error: "Associated listing is unavailable." });
                }
                if (counterQty > Number(listing.quantity)) {
                    return res.status(400).json({
                        success: false,
                        error: `Counter-offer quantity (${counterQty} kg) cannot exceed available quantity (${listing.quantity} kg).`
                    });
                }
            }

            const rawCounterPrice = req.body.counterPrice !== undefined && req.body.counterPrice !== ""
                ? req.body.counterPrice
                : (request.offeredPrice !== undefined ? request.offeredPrice : (listing ? listing.price : undefined));
            let counterPrice;
            if (rawCounterPrice !== undefined && rawCounterPrice !== null && String(rawCounterPrice).trim() !== "") {
                counterPrice = roundQuantity(rawCounterPrice);
                if (!Number.isFinite(counterPrice) || counterPrice < 0) {
                    return res.status(400).json({ success: false, error: "Counter-offer price per kg cannot be negative." });
                }
            }

            const counterNote = typeof req.body.counterNote === "string" ? req.body.counterNote.trim().slice(0, 500) : "";
            const counterTotal = counterPrice !== undefined ? roundQuantity(counterQty * counterPrice) : undefined;

            const updated = await Request.findOneAndUpdate(
                { _id: request._id, receiverId: userId, status: { $in: ["PENDING", "COUNTER_OFFERED"] } },
                {
                    $set: {
                        status: "COUNTER_OFFERED",
                        counterOffer: {
                            quantity: counterQty,
                            pricePerKg: counterPrice,
                            estimatedTotal: counterTotal,
                            note: counterNote,
                            offeredAt: new Date()
                        }
                    },
                    $push: {
                        history: {
                            actorRole: request.receiverModel === "FarmerLogin" ? "farmer" : "company",
                            action: "COUNTER_OFFERED",
                            quantity: counterQty,
                            pricePerKg: counterPrice,
                            note: counterNote || `Counter-offered ${counterQty} kg${counterPrice !== undefined ? ` at ₹${counterPrice}/kg` : ""}.`,
                            timestamp: new Date()
                        }
                    }
                },
                { new: true }
            );
            if (!updated) {
                return res.status(409).json({ success: false, error: "This request has already been processed." });
            }

            const receiverLabel = req.user.companyName || req.user.name || "The farmer";
            await createNotification({
                userId: request.senderId,
                userModel: request.senderModel,
                type: "COUNTER_OFFER",
                message: `${receiverLabel} sent a counter-offer: ${counterQty} kg${counterPrice !== undefined ? ` at ₹${counterPrice}/kg` : ""}.`,
                relatedId: request._id,
                relatedModel: "Request",
                link: "/requests/sent",
                sendEmail: true,
                emailSubject: "New Counter-Offer Received - WasteToWealth"
            });

            return res.json({
                success: true,
                status: "COUNTER_OFFERED",
                counterOffer: updated.counterOffer
            });
        }

        if (status === "REJECTED") {
            if (request.status !== "PENDING" && request.status !== "COUNTER_OFFERED") {
                return res.status(400).json({
                    success: false,
                    error: `This request has already been ${request.status.toLowerCase()}.`
                });
            }
            const rejectedRequest = await Request.findOneAndUpdate(
                { _id: request._id, receiverId: userId, status: { $in: ["PENDING", "COUNTER_OFFERED"] } },
                {
                    $set: { status: "REJECTED" },
                    $push: {
                        history: {
                            actorRole: request.receiverModel === "FarmerLogin" ? "farmer" : "company",
                            action: "REJECTED",
                            note: "Request declined by seller.",
                            timestamp: new Date()
                        }
                    }
                },
                { new: true }
            );
            if (!rejectedRequest) {
                return res.status(409).json({ success: false, error: "This request has already been processed." });
            }

            const receiverLabel = req.user.companyName || req.user.name || "The seller";
            await createNotification({
                userId: request.senderId,
                userModel: request.senderModel,
                type: "REQUEST_REJECTED",
                message: `${receiverLabel} declined your purchase request.`,
                relatedId: request._id,
                relatedModel: "Request",
                link: "/requests/sent",
                sendEmail: true
            });

            return res.json({ success: true, status: "REJECTED" });
        }

        // status === "ACCEPTED"
        if (request.status !== "PENDING") {
            return res.status(400).json({
                success: false,
                error: request.status === "COUNTER_OFFERED"
                    ? "Waiting for buyer response to your counter-offer."
                    : `This request has already been ${request.status.toLowerCase()}.`
            });
        }

        const isFarmerListingRequest = Boolean(
            request.listingId && (!request.listingModel || request.listingModel === "FarmersListing")
        );
        const rawAcceptedQty =
            req.body.acceptedQuantity !== undefined &&
            req.body.acceptedQuantity !== null &&
            String(req.body.acceptedQuantity).trim() !== ""
                ? req.body.acceptedQuantity
                : request.requestedQuantity;

        if (isFarmerListingRequest && (rawAcceptedQty === undefined || rawAcceptedQty === null || String(rawAcceptedQty).trim() === "")) {
            return res.status(400).json({
                success: false,
                error: "Please specify the accepted quantity (kg) to deduct from your listing."
            });
        }

        const acceptedQty = isFarmerListingRequest ? roundQuantity(rawAcceptedQty) : null;
        const result = await acceptWithFarmerStockDeduction({
            request,
            expectedStatus: "PENDING",
            actorId: userId,
            actorField: "receiverId",
            qtyToDeduct: acceptedQty,
            historyEntry: {
                actorRole: request.receiverModel === "FarmerLogin" ? "farmer" : "company",
                action: "ACCEPTED",
                quantity: acceptedQty || undefined,
                pricePerKg: request.offeredPrice,
                note: acceptedQty ? `Request accepted for ${acceptedQty} kg.` : "Request accepted.",
                timestamp: new Date()
            }
        });

        if (result.error) {
            return res.status(result.errorStatus).json({ success: false, error: result.error });
        }

        await createOrderForAcceptedRequest(result.claimed, {
            acceptedQty: result.acceptedQty || acceptedQty,
            finalPrice: request.offeredPrice
        });

        const receiverLabel = req.user.companyName || req.user.name || "The seller";
        await createNotification({
            userId: request.senderId,
            userModel: request.senderModel,
            type: "REQUEST_ACCEPTED",
            message: `${receiverLabel} accepted your purchase request${acceptedQty ? ` for ${acceptedQty} kg` : ""}.`,
            relatedId: request._id,
            relatedModel: "Request",
            link: `/order/${request._id}`,
            sendEmail: true,
            emailSubject: "Purchase Request Accepted - WasteToWealth"
        });

        return res.json({
            success: true,
            status: "ACCEPTED",
            acceptedQuantity: acceptedQty,
            remainingQuantity: result.updatedListing ? result.updatedListing.quantity : null,
            listingStatus: result.updatedListing ? result.updatedListing.status : null
        });

    } catch (error) {
        console.error("Update Request Status Error:", error);
        res.status(500).json({ success: false, error: "Server error" });
    }
});

// --- View Routes ---

// 3. User Dashboard (Incoming & Sent Requests)
router.get("/dashboard", isLoggedIn, async (req, res) => {
    try {
        const userId = req.user._id;

        const incomingRequests = await Request.find({ receiverId: userId })
            .populate('senderId')
            .populate('listingId')
            .sort({ createdAt: -1 });

        const sentRequests = await Request.find({ senderId: userId })
            .populate('receiverId')
            .populate('listingId')
            .sort({ createdAt: -1 });

        res.render("dashboard", {
            currentUser: req.user,
            incomingRequests,
            sentRequests
        });

    } catch (error) {
        console.error("Dashboard Error:", error);
        req.flash("error", "Error loading dashboard");
        res.redirect("/");
    }
});

// 4. Incoming Purchase Requests Page
router.get("/requests", isLoggedIn, async (req, res) => {
    try {
        const requests = await Request.find({ receiverId: req.user._id })
            .populate("senderId")
            .populate("listingId")
            .sort({ createdAt: -1 });

        res.render("requests", {
            currentUser: req.user,
            mode: "incoming",
            requests
        });
    } catch (error) {
        console.error("Incoming requests error:", error);
        req.flash("error", "Unable to load purchase requests.");
        res.redirect("/dashboard");
    }
});

// 5. Sent Purchase Requests Page
router.get("/requests/sent", isLoggedIn, async (req, res) => {
    try {
        const requests = await Request.find({ senderId: req.user._id })
            .populate("receiverId")
            .populate("listingId")
            .sort({ createdAt: -1 });

        res.render("requests", {
            currentUser: req.user,
            mode: "sent",
            requests
        });
    } catch (error) {
        console.error("Sent requests error:", error);
        req.flash("error", "Unable to load sent purchase requests.");
        res.redirect("/dashboard");
    }
});

module.exports = router;
