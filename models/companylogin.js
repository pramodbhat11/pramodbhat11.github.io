const mongoose = require("mongoose");
const passportLocalMongoose = require("passport-local-mongoose");

const Schema = mongoose.Schema;

const CompanyLoginSchema = new Schema({
    companyName: { type: String, required: true },
    ownerName: { type: String },
    industryType: { type: String },

    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    googleId: { type: String }, // Google OAuth subject identifier (sub)
    picture: { type: String },
    pictureFileId: { type: String },
    authProvider: { type: String, enum: ["local", "google"], default: "google" },
    otp: { type: String },
    otpExpires: { type: Date },
    isVerified: { type: Boolean, default: false },
    isProfileCompleted: { type: Boolean, default: false },
    contactNumber: { type: String },
    privacy: {
        showEmail: { type: Boolean, default: true },
        showPhone: { type: Boolean, default: true }
    },

    address: { type: String },
    companyDetails: { type: String },
    location: {
        district: { type: String },
        state: { type: String }
    },


    wasteTypesRequired: [{ type: String }],
    minQuantityRequired: { type: Number },

    gstNumber: { type: String },
    companyLicenseNumber: { type: String }

}, { timestamps: true });

CompanyLoginSchema.index(
    { googleId: 1 },
    { unique: true, partialFilterExpression: { googleId: { $type: "string" } } }
);

// Plugin for passport-local-mongoose to handle authentication
CompanyLoginSchema.plugin(passportLocalMongoose, {
    usernameField: "email"  // Use email as the username field
});

module.exports = mongoose.model("CompanyLogin", CompanyLoginSchema);