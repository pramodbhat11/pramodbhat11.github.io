const nodemailer = require("nodemailer");

let cachedTransporter = null;

function isEmailConfigured() {
    return Boolean(process.env.EMAIL_USER && process.env.EMAIL_PASS);
}

function getTransporter() {
    if (!isEmailConfigured()) return null;
    if (!cachedTransporter) {
        cachedTransporter = nodemailer.createTransport({
            service: process.env.EMAIL_SERVICE || "gmail",
            auth: {
                user: process.env.EMAIL_USER,
                pass: process.env.EMAIL_PASS
            },
            connectionTimeout: 8000,
            greetingTimeout: 8000,
            socketTimeout: 10000
        });
    }
    return cachedTransporter;
}

const sendEmail = async (email, otp) => {
    const transporter = getTransporter();
    if (!transporter) {
        throw new Error("Email service is not configured on the server.");
    }

    const mailOptions = {
        from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
        to: email,
        subject: "Your Verification OTP - WasteToWealth",
        text: `Your OTP is: ${otp}. It is valid for 10 minutes.`,
        html: `<h3>WasteToWealth Verification</h3>
               <p>Your OTP is: <strong>${otp}</strong></p>
               <p>This code expires in 10 minutes.</p>`
    };

    try {
        await transporter.sendMail(mailOptions);
    } catch (error) {
        console.error("Error sending OTP email:", error.code || error.message);
        throw new Error("Unable to send verification email right now. Please try again later.");
    }
};

async function sendNotificationEmail({ to, subject, text, html }) {
    const transporter = getTransporter();
    if (!transporter || !to || !subject) {
        return { sent: false, reason: !transporter ? "not_configured" : "missing_recipient" };
    }

    try {
        await transporter.sendMail({
            from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
            to,
            subject,
            text,
            html
        });
        return { sent: true };
    } catch (error) {
        console.warn("Notification email skipped:", error.code || error.message);
        return { sent: false, reason: "send_failed" };
    }
}

module.exports = sendEmail;
module.exports.isEmailConfigured = isEmailConfigured;
module.exports.sendNotificationEmail = sendNotificationEmail;
