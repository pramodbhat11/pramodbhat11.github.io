const mongoose = require("mongoose");

const appSessionSchema = new mongoose.Schema({
    sid: { type: String, required: true, unique: true, index: true },
    data: { type: String, required: true },
    expiresAt: { type: Date, required: true }
}, { timestamps: true });

appSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("AppSession", appSessionSchema);
