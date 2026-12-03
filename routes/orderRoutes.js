const express = require("express");
const router = express.Router();
const Order = require("../models/Order");
const Request = require("../models/Request");
const { isLoggedIn } = require("../middleware");
const { requireCsrf } = require("../middleware/csrf");

const ALLOWED_ORDER_STATUSES = new Set(["ACCEPTED", "PICKUP_SCHEDULED", "COMPLETED"]);

function isOrderParticipant(requestDoc, userId) {
    if (!requestDoc || !userId) return false;
    const uid = userId.toString();
    return (
        requestDoc.senderId.toString() === uid ||
        requestDoc.receiverId.toString() === uid
    );
}

// 1. Get Order Details (Participants only)
router.get("/order/:requestId", isLoggedIn, async (req, res) => {
    try {
        const order = await Order.findOne({ requestId: req.params.requestId }).populate("requestId");
        if (!order || !order.requestId) {
            req.flash("error", "Order not found");
            return res.redirect("/dashboard");
        }

        if (!isOrderParticipant(order.requestId, req.user._id)) {
            req.flash("error", "Unauthorized access to order");
            return res.status(403).redirect("/dashboard");
        }

        res.render("order", { order, currentUser: req.user });
    } catch (err) {
        console.error(err);
        res.redirect("/dashboard");
    }
});

// 2. Update Order Status (Participants only + CSRF + status validation)
router.post("/order/:id/update", isLoggedIn, requireCsrf, async (req, res) => {
    try {
        const { status, note } = req.body;
        if (!ALLOWED_ORDER_STATUSES.has(status)) {
            return res.status(400).json({ error: "Invalid order status" });
        }

        const order = await Order.findById(req.params.id).populate("requestId");
        if (!order) return res.status(404).json({ error: "Order not found" });

        if (!isOrderParticipant(order.requestId, req.user._id)) {
            return res.status(403).json({ error: "Unauthorized to update this order" });
        }

        order.status = status;
        order.timeline.push({
            status,
            note: typeof note === "string" ? note.slice(0, 300) : "Status updated."
        });
        await order.save();

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Server error" });
    }
});

module.exports = router;
