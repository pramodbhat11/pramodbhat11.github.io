const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const Order = require("../models/Order");
const Request = require("../models/Request");
const FarmersListing = require("../models/FarmersListing");
const { isLoggedIn } = require("../middleware");
const { requireCsrf } = require("../middleware/csrf");
const { createNotification } = require("../utils/notifications");

const ALLOWED_ORDER_STATUSES = new Set(["ACCEPTED", "PICKUP_SCHEDULED", "COMPLETED", "CANCELLED"]);
const FORWARD_ORDER_STATUSES = new Set(["PICKUP_SCHEDULED", "COMPLETED"]);

function isOrderParticipant(requestDoc, userId) {
    if (!requestDoc || !userId) return false;
    const uid = userId.toString();
    const senderId = requestDoc.senderId && requestDoc.senderId._id ? requestDoc.senderId._id.toString() : String(requestDoc.senderId || "");
    const receiverId = requestDoc.receiverId && requestDoc.receiverId._id ? requestDoc.receiverId._id.toString() : String(requestDoc.receiverId || "");
    return senderId === uid || receiverId === uid;
}

// 0. List My Orders (Participants only)
router.get("/orders", isLoggedIn, async (req, res) => {
    try {
        const userRequests = await Request.find({
            $or: [{ senderId: req.user._id }, { receiverId: req.user._id }]
        }).select("_id");

        const requestIds = userRequests.map((r) => r._id);
        const orders = requestIds.length
            ? await Order.find({ requestId: { $in: requestIds } })
                .populate({
                    path: "requestId",
                    populate: [
                        { path: "senderId", select: "name companyName email location village address" },
                        { path: "receiverId", select: "name companyName email location village address" },
                        { path: "listingId" }
                    ]
                })
                .sort({ createdAt: -1 })
            : [];

        const validOrders = orders.filter((o) => o.requestId);
        const statusFilter = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "ALL";
        const filteredOrders = statusFilter !== "ALL" && ALLOWED_ORDER_STATUSES.has(statusFilter)
            ? validOrders.filter((o) => o.status === statusFilter)
            : validOrders;

        res.render("orders", {
            currentUser: req.user,
            orders: filteredOrders,
            totalOrders: validOrders.length,
            statusFilter
        });
    } catch (err) {
        console.error("Orders list error:", err);
        req.flash("error", "Unable to load orders.");
        res.redirect("/dashboard");
    }
});

// 1. Get Order Details (Participants only)
router.get("/order/:requestId", isLoggedIn, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.requestId)) {
            req.flash("error", "Order not found");
            return res.redirect("/orders");
        }
        const order = await Order.findOne({ requestId: req.params.requestId }).populate({
            path: "requestId",
            populate: [
                { path: "senderId", select: "name companyName email" },
                { path: "receiverId", select: "name companyName email" },
                { path: "listingId", select: "wastetype wastetypeRequired location price" }
            ]
        });
        if (!order || !order.requestId) {
            req.flash("error", "Order not found");
            return res.redirect("/orders");
        }

        if (!isOrderParticipant(order.requestId, req.user._id)) {
            req.flash("error", "Unauthorized access to order");
            return res.status(403).redirect("/orders");
        }

        res.render("order", { order, currentUser: req.user });
    } catch (err) {
        console.error(err);
        res.redirect("/orders");
    }
});

// 2. Update Order Status (Participants only + CSRF + forward transition validation)
router.post("/order/:id/update", isLoggedIn, requireCsrf, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ error: "Invalid order ID" });
        }
        const { status, note } = req.body;
        if (!FORWARD_ORDER_STATUSES.has(status)) {
            return res.status(400).json({ error: "Invalid order status" });
        }

        const order = await Order.findById(req.params.id).populate("requestId");
        if (!order || !order.requestId) return res.status(404).json({ error: "Order not found" });

        if (!isOrderParticipant(order.requestId, req.user._id)) {
            return res.status(403).json({ error: "Unauthorized to update this order" });
        }

        if (order.status === "CANCELLED" || order.status === "COMPLETED") {
            return res.status(400).json({ error: `Cannot update an order that is already ${order.status.toLowerCase()}.` });
        }
        if (order.status === "ACCEPTED" && status === "COMPLETED") {
            return res.status(400).json({ error: "Please schedule pickup before marking this order completed." });
        }

        order.status = status;
        order.timeline.push({
            status,
            note: typeof note === "string" && note.trim() ? note.trim().slice(0, 300) : "Status updated."
        });
        await order.save();

        const reqDoc = order.requestId;
        const isSender = reqDoc.senderId.toString() === req.user._id.toString();
        const otherId = isSender ? reqDoc.receiverId : reqDoc.senderId;
        const otherModel = isSender ? reqDoc.receiverModel : reqDoc.senderModel;
        const actorLabel = req.user.companyName || req.user.name || "Your trade partner";

        await createNotification({
            userId: otherId,
            userModel: otherModel,
            type: "ORDER_UPDATE",
            message: `${actorLabel} updated order status to ${status.replace(/_/g, " ")}.`,
            relatedId: order._id,
            relatedModel: "Order",
            link: `/order/${reqDoc._id}`,
            sendEmail: true
        });

        res.json({ success: true, status: order.status });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Server error" });
    }
});

// 3. Cancel Order & Safely Release Reserved/Deducted Stock
router.post("/order/:id/cancel", isLoggedIn, requireCsrf, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ success: false, error: "Invalid order ID" });
        }

        const existing = await Order.findById(req.params.id).populate("requestId");
        if (!existing || !existing.requestId) {
            return res.status(404).json({ success: false, error: "Order not found" });
        }
        if (!isOrderParticipant(existing.requestId, req.user._id)) {
            return res.status(403).json({ success: false, error: "Unauthorized to cancel this order" });
        }
        if (existing.status === "COMPLETED" || existing.status === "CANCELLED") {
            return res.status(400).json({
                success: false,
                error: `Order cannot be cancelled because it is already ${existing.status.toLowerCase()}.`
            });
        }

        const cleanReason = typeof req.body.reason === "string" ? req.body.reason.trim().slice(0, 400) : "";

        const cancelledOrder = await Order.findOneAndUpdate(
            {
                _id: existing._id,
                status: { $in: ["ACCEPTED", "PICKUP_SCHEDULED"] },
                stockReleased: { $ne: true }
            },
            {
                $set: {
                    status: "CANCELLED",
                    cancelledBy: req.user._id,
                    cancellationReason: cleanReason || undefined,
                    stockReleased: true
                },
                $push: {
                    timeline: {
                        status: "CANCELLED",
                        timestamp: new Date(),
                        note: cleanReason ? `Order cancelled: ${cleanReason}` : "Order cancelled and stock released."
                    }
                }
            },
            { new: true }
        );

        if (!cancelledOrder) {
            return res.status(409).json({ success: false, error: "Order was already updated or cancelled." });
        }

        const reqDoc = existing.requestId;
        const qtyToRelease = Number(existing.quantity || reqDoc.acceptedQuantity || reqDoc.requestedQuantity || 0);
        const isFarmerListing = Boolean(reqDoc.listingId && (!reqDoc.listingModel || reqDoc.listingModel === "FarmersListing"));

        let restoredListing = null;
        if (isFarmerListing && Number.isFinite(qtyToRelease) && qtyToRelease > 0) {
            restoredListing = await FarmersListing.findOneAndUpdate(
                { _id: reqDoc.listingId },
                { $inc: { quantity: Math.round(qtyToRelease * 100) / 100 } },
                { new: true }
            );
            if (restoredListing && restoredListing.status === "SOLD" && Number(restoredListing.quantity) > 0) {
                await FarmersListing.updateOne(
                    { _id: restoredListing._id, status: "SOLD" },
                    { $set: { status: "ACTIVE" } }
                );
                restoredListing.status = "ACTIVE";
            }
        }

        await Request.updateOne(
            { _id: reqDoc._id },
            {
                $set: { status: "CANCELLED" },
                $push: {
                    history: {
                        actorRole: req.user.companyName ? "company" : "farmer",
                        action: "ORDER_CANCELLED",
                        quantity: qtyToRelease || undefined,
                        note: cleanReason || "Order cancelled; stock released.",
                        timestamp: new Date()
                    }
                }
            }
        );

        const isSender = reqDoc.senderId.toString() === req.user._id.toString();
        const otherId = isSender ? reqDoc.receiverId : reqDoc.senderId;
        const otherModel = isSender ? reqDoc.receiverModel : reqDoc.senderModel;
        const actorLabel = req.user.companyName || req.user.name || "Your trade partner";

        await createNotification({
            userId: otherId,
            userModel: otherModel,
            type: "ORDER_CANCELLED",
            message: `${actorLabel} cancelled the order${qtyToRelease ? ` (${qtyToRelease} kg released back to listing)` : ""}.`,
            relatedId: cancelledOrder._id,
            relatedModel: "Order",
            link: `/order/${reqDoc._id}`,
            sendEmail: true,
            emailSubject: "Order Cancelled - WasteToWealth"
        });

        return res.json({
            success: true,
            status: "CANCELLED",
            releasedQuantity: qtyToRelease || 0,
            listingQuantity: restoredListing ? restoredListing.quantity : null
        });
    } catch (err) {
        console.error("Order cancel error:", err);
        return res.status(500).json({ success: false, error: "Server error" });
    }
});

module.exports = router;
