const mongoose = require("mongoose");

const encryptedTokenSchema = new mongoose.Schema({
    iv: { type: String },
    tag: { type: String },
    content: { type: String }
}, { _id: false });

const authRefreshTokenSchema = new mongoose.Schema({
    sessionId: { type: String, required: true, unique: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    userModel: {
        type: String,
        required: true,
        enum: ["FarmerLogin", "CompanyLogin"]
    },
    role: {
        type: String,
        required: true,
        enum: ["farmer", "company"]
    },
    provider: {
        type: String,
        default: "local",
        enum: ["local", "google"]
    },
    tokenHash: { type: String, required: true, unique: true, index: true },
    expiresAt: { type: Date, required: true },
    lastUsedAt: { type: Date },
    revokedAt: { type: Date, default: null },
    providerRefreshToken: encryptedTokenSchema,
    providerAccessToken: encryptedTokenSchema
}, { timestamps: true });

authRefreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("AuthRefreshToken", authRefreshTokenSchema);
