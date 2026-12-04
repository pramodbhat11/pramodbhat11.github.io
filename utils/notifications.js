const Notification = require("../models/Notification");
const { getModelByName } = require("./authUser");
const { getCanonicalBaseUrl } = require("./appUrl");
const { isEmailConfigured, sendNotificationEmail } = require("./sendEmail");

function escapeHtml(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

async function createNotification({
    userId,
    userModel,
    type,
    message,
    relatedId = null,
    relatedModel = null,
    link = "/notifications",
    sendEmail = false,
    emailSubject = null
}) {
    if (!userId || !userModel || !type || !message) {
        return null;
    }

    const cleanMessage = String(message).slice(0, 300);
    let created = null;
    try {
        created = await Notification.create({
            userId,
            userModel,
            type,
            message: cleanMessage,
            relatedId: relatedId || undefined,
            relatedModel: relatedModel || undefined,
            link
        });
    } catch (err) {
        console.warn("Notification creation skipped:", err && err.message ? err.message : err);
        return null;
    }

    if (sendEmail && isEmailConfigured()) {
        try {
            const Model = getModelByName(userModel);
            const recipient = Model ? await Model.findById(userId).select("email name companyName") : null;
            if (recipient && recipient.email) {
                const actionUrl = `${getCanonicalBaseUrl()}${link && link.startsWith("/") ? link : "/notifications"}`;
                const subject = emailSubject || `WasteToWealth: ${type.replace(/_/g, " ")}`;
                void sendNotificationEmail({
                    to: recipient.email,
                    subject,
                    text: `${cleanMessage}\n\nView details: ${actionUrl}`,
                    html: `<div style="font-family:sans-serif;max-width:560px;line-height:1.5;">
                             <h2 style="color:#09271C;">WasteToWealth Update</h2>
                             <p>${escapeHtml(cleanMessage)}</p>
                             <p><a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:10px 18px;background:#16a34a;color:#fff;text-decoration:none;border-radius:999px;">View Details</a></p>
                           </div>`
                });
            }
        } catch (emailErr) {
            console.warn("Email notification lookup skipped:", emailErr && emailErr.message ? emailErr.message : emailErr);
        }
    }

    return created;
}

module.exports = {
    createNotification
};
