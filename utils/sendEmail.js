const nodemailer = require("nodemailer");

const sendEmail = async (email, otp) => {
    if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
        throw new Error("Email service is not configured on the server.");
    }

    const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: {
            user: process.env.EMAIL_USER,
            pass: process.env.EMAIL_PASS
        }
    });

    const mailOptions = {
        from: process.env.EMAIL_USER,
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

module.exports = sendEmail;
