const sendEmail = require("./sendEmail");

/**
 * Generates a 6-digit numeric OTP string.
 */
function generateOtp() {
    return Math.floor(100000 + Math.random() * 900000).toString();
}

function isLocalDevRequest(req) {
    if (process.env.NODE_ENV === "production") {
        return false;
    }

    const host = (req.hostname || "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/**
 * Sends the registration OTP via email, with a localhost-only dev fallback
 * when SMTP delivery fails in non-production environments.
 */
async function deliverRegistrationOtp({ req, email, otp, role = null }) {
    try {
        await sendEmail(email, otp);
        if (req.session) {
            delete req.session.devOtpNotice;
        }
        return { delivered: true, usedDevFallback: false };
    } catch (emailErr) {
        if (isLocalDevRequest(req)) {
            console.warn(`[DEV OTP FALLBACK] Email delivery failed (${emailErr.message}). OTP for ${email}: ${otp}`);
            if (req.session) {
                req.session.devOtpNotice = { email, role, otp };
            }
            return { delivered: false, usedDevFallback: true };
        }
        throw emailErr;
    }
}

module.exports = {
    deliverRegistrationOtp,
    generateOtp
};
