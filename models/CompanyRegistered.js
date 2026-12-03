const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const CompanyRegisteredSchema = new Schema({
    email: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true
    },
    userId: {
        type: Schema.Types.ObjectId,
        required: true,
        ref: "CompanyLogin"
    },
    isCompleted: {
        type: Boolean,
        default: true
    },
    registeredAt: {
        type: Date,
        default: Date.now
    }
}, {
    collection: "companyregistered",
    timestamps: true
});

module.exports = mongoose.model("CompanyRegistered", CompanyRegisteredSchema);
