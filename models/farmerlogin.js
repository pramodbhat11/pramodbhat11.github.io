const mongoose = require("mongoose");
const schema = mongoose.Schema;
const passportLocalMongoose = require("passport-local-mongoose");

const FarmerSchema = new schema({
    name: { type: String, required: true },
    village: { type: String },
    location: { type: String },
    farmDetails: { type: String },
    mobileNumber: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    googleId: { type: String }, // Google OAuth subject identifier (sub)
    picture: { type: String },
    pictureFileId: { type: String },
    authProvider: { type: String, enum: ["local", "google"], default: "google" },
    otp: { type: String },
    otpExpires: { type: Date },
    isVerified: { type: Boolean, default: false },
    isProfileCompleted: { type: Boolean, default: false },
    privacy: {
        showEmail: { type: Boolean, default: false },
        showPhone: { type: Boolean, default: false }
    }
    // passport-local-mongoose retained for backward compatibility with existing MongoDB Atlas documents
}, {
    collection: "farmerlogin",
    timestamps: true
});

FarmerSchema.index(
    { googleId: 1 },
    { unique: true, partialFilterExpression: { googleId: { $type: "string" } } }
);

FarmerSchema.plugin(passportLocalMongoose, {
    usernameField: "email"  // Use email as the username field
});

module.exports = mongoose.model("FarmerLogin", FarmerSchema);