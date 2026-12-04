const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const Request = require("../models/Request");
const Chat = require("../models/Chat");
const { isLoggedIn } = require("../middleware");
const { requireCsrf } = require("../middleware/csrf");
const { createNotification } = require("../utils/notifications");

function isParticipant(requestDoc, userId) {
    if (!requestDoc || !userId) return false;
    const uid = userId.toString();
    const sender = requestDoc.senderId && requestDoc.senderId._id ? requestDoc.senderId._id.toString() : String(requestDoc.senderId || "");
    const receiver = requestDoc.receiverId && requestDoc.receiverId._id ? requestDoc.receiverId._id.toString() : String(requestDoc.receiverId || "");
    return sender === uid || receiver === uid;
}

function getOtherParty(requestDoc, userId) {
    const uid = userId.toString();
    const sender = requestDoc.senderId;
    const receiver = requestDoc.receiverId;
    const senderIdStr = sender && sender._id ? sender._id.toString() : String(sender || "");
    if (senderIdStr === uid) {
        return { user: receiver, model: requestDoc.receiverModel };
    }
    return { user: sender, model: requestDoc.senderModel };
}

async function loadThreadsForUser(userId) {
    const requests = await Request.find({
        $or: [{ senderId: userId }, { receiverId: userId }],
        status: { $in: ["PENDING", "COUNTER_OFFERED", "ACCEPTED"] }
    })
        .populate("senderId", "name companyName email picture location village address")
        .populate("receiverId", "name companyName email picture location village address")
        .populate("listingId", "wastetype wastetypeRequired location price offeredPrice")
        .sort({ createdAt: -1 });

    const requestIds = requests.map((r) => r._id);
    const allChats = requestIds.length
        ? await Chat.find({ requestId: { $in: requestIds } }).sort({ timestamp: -1 })
        : [];

    const lastChatByReq = new Map();
    const unreadByReq = new Map();

    for (const chat of allChats) {
        const key = chat.requestId.toString();
        if (!lastChatByReq.has(key)) {
            lastChatByReq.set(key, chat);
        }
        if (!chat.read && chat.senderId.toString() !== userId.toString()) {
            unreadByReq.set(key, (unreadByReq.get(key) || 0) + 1);
        }
    }

    return requests
        .filter((r) => r.senderId && r.receiverId)
        .map((r) => {
            const key = r._id.toString();
            const other = getOtherParty(r, userId);
            const lastChat = lastChatByReq.get(key) || null;
            return {
                request: r,
                otherUser: other.user,
                otherModel: other.model,
                lastMessage: lastChat ? lastChat.message : (r.message || "Purchase request conversation started"),
                lastTimestamp: lastChat ? lastChat.timestamp : r.createdAt,
                unreadCount: unreadByReq.get(key) || 0
            };
        })
        .sort((a, b) => new Date(b.lastTimestamp) - new Date(a.lastTimestamp));
}

router.get("/messages", isLoggedIn, async (req, res) => {
    try {
        const threads = await loadThreadsForUser(req.user._id);
        const firstId = threads.length > 0 ? threads[0].request._id.toString() : null;
        let activeThread = null;
        let activeMessages = [];

        if (firstId) {
            activeThread = threads[0];
            await Chat.updateMany(
                { requestId: firstId, senderId: { $ne: req.user._id }, read: false },
                { $set: { read: true } }
            );
            activeMessages = await Chat.find({ requestId: firstId }).sort({ timestamp: 1 });
            activeThread.unreadCount = 0;
        }

        res.render("messages-hub", {
            currentUser: req.user,
            threads,
            activeThread,
            activeMessages
        });
    } catch (err) {
        console.error("Messages hub error:", err);
        req.flash("error", "Unable to load messages.");
        res.redirect("/dashboard");
    }
});

router.get("/messages/:requestId", isLoggedIn, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.requestId)) {
            req.flash("error", "Conversation not found.");
            return res.redirect("/messages");
        }

        const threads = await loadThreadsForUser(req.user._id);
        const activeThread = threads.find((t) => t.request._id.toString() === req.params.requestId) || null;

        if (!activeThread) {
            req.flash("error", "Conversation not found or unauthorized.");
            return res.redirect("/messages");
        }

        await Chat.updateMany(
            { requestId: req.params.requestId, senderId: { $ne: req.user._id }, read: false },
            { $set: { read: true } }
        );
        activeThread.unreadCount = 0;

        const activeMessages = await Chat.find({ requestId: req.params.requestId }).sort({ timestamp: 1 });

        res.render("messages-hub", {
            currentUser: req.user,
            threads,
            activeThread,
            activeMessages
        });
    } catch (err) {
        console.error("Message thread error:", err);
        req.flash("error", "Unable to open conversation.");
        res.redirect("/messages");
    }
});

router.get("/messages/:requestId/poll", isLoggedIn, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.requestId)) {
            return res.status(400).json({ success: false, error: "Invalid conversation ID." });
        }
        const requestDoc = await Request.findById(req.params.requestId);
        if (!requestDoc || !isParticipant(requestDoc, req.user._id)) {
            return res.status(403).json({ success: false, error: "Unauthorized." });
        }

        await Chat.updateMany(
            { requestId: requestDoc._id, senderId: { $ne: req.user._id }, read: false },
            { $set: { read: true } }
        );

        const messages = await Chat.find({ requestId: requestDoc._id }).sort({ timestamp: 1 });
        return res.json({
            success: true,
            messages: messages.map((m) => ({
                _id: m._id,
                senderId: m.senderId.toString(),
                message: m.message,
                timestamp: m.timestamp
            }))
        });
    } catch (err) {
        console.error("Message poll error:", err);
        return res.status(500).json({ success: false, error: "Server error" });
    }
});

router.post("/messages/:requestId", isLoggedIn, requireCsrf, async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.requestId)) {
            return res.status(400).json({ success: false, error: "Invalid conversation ID." });
        }

        const requestDoc = await Request.findById(req.params.requestId);
        if (!requestDoc || !isParticipant(requestDoc, req.user._id)) {
            return res.status(403).json({ success: false, error: "Unauthorized." });
        }
        if (requestDoc.status === "REJECTED" || requestDoc.status === "CANCELLED") {
            return res.status(400).json({ success: false, error: "This conversation is closed because the request was declined or cancelled." });
        }

        const text = typeof req.body.message === "string" ? req.body.message.trim().slice(0, 2000) : "";
        if (!text) {
            return res.status(400).json({ success: false, error: "Message cannot be empty." });
        }

        const chat = await Chat.create({
            requestId: requestDoc._id,
            senderId: req.user._id,
            message: text,
            read: false
        });

        const isSender = requestDoc.senderId.toString() === req.user._id.toString();
        const recipientId = isSender ? requestDoc.receiverId : requestDoc.senderId;
        const recipientModel = isSender ? requestDoc.receiverModel : requestDoc.senderModel;
        const senderLabel = req.user.companyName || req.user.name || "A user";

        await createNotification({
            userId: recipientId,
            userModel: recipientModel,
            type: "NEW_MESSAGE",
            message: `New message from ${senderLabel}: "${text.slice(0, 80)}"`,
            relatedId: requestDoc._id,
            relatedModel: "Request",
            link: `/messages/${requestDoc._id}`
        });

        if (req.xhr || (req.accepts("json") && !req.accepts("html"))) {
            return res.json({
                success: true,
                chat: {
                    _id: chat._id,
                    senderId: chat.senderId.toString(),
                    message: chat.message,
                    timestamp: chat.timestamp
                }
            });
        }

        return res.redirect(`/messages/${requestDoc._id}`);
    } catch (err) {
        console.error("Send message error:", err);
        if (req.xhr || (req.accepts("json") && !req.accepts("html"))) {
            return res.status(500).json({ success: false, error: "Failed to send message." });
        }
        req.flash("error", "Failed to send message.");
        return res.redirect(`/messages/${req.params.requestId}`);
    }
});

// Preserve legacy /chat/:requestId link by redirecting to the unified dark-green message thread
router.get("/chat/:requestId", isLoggedIn, (req, res) => {
    return res.redirect(`/messages/${req.params.requestId}`);
});

module.exports = router;
