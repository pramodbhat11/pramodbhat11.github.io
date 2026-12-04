const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const CompanyListingSchema = new Schema({
  companyId: {
    type: Schema.Types.ObjectId,
    ref: "CompanyLogin",
    index: true
  },

  companyName: {
    type: String,
    required: true
  },

  wastetypeRequired: {
    type: String,
    required: true
  },

  requiredQuantity: {
    type: Number,
    required: true
  },

  offeredPrice: {
    type: Number,
    required: false
  },

  location: {
    type: String,
    required: true
  },

  contactEmail: {
    type: String,
    required: true,
    lowercase: true,
    trim: true
  },

  contactPhone: {
    type: String,
    required: true
  },
  description: {
    type: String
  },
  status: {
    type: String,
    enum: ["ACTIVE", "INACTIVE", "FULFILLED"],
    default: "ACTIVE",
    index: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  }

}, { timestamps: true });

module.exports = mongoose.model("CompanyListing", CompanyListingSchema);
