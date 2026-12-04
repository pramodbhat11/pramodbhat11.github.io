const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const ListingImageSchema = new Schema({
  url: {
    type: String,
    required: true
  },
  fileId: {
    type: String,
    default: null
  },
  name: {
    type: String,
    default: ""
  },
  mimeType: {
    type: String,
    default: ""
  },
  size: {
    type: Number,
    default: 0
  },
  isCover: {
    type: Boolean,
    default: false
  },
  order: {
    type: Number,
    default: 0
  }
}, { _id: false });

const FarmersListingSchema = new Schema({
  farmerId: {
    type: Schema.Types.ObjectId,
    ref: "FarmerLogin",
    index: true
  },

  farmerName: {
    type: String,
    required: true
  },

  wastetype: {
    type: String,
    required: true
  },

  quantity: {
    type: Number,
    required: true
  },

  price: {
    type: Number,
    required: true
  },

  location: {
    type: String,
    required: true
  },

  description: {
    type: String,
    trim: true,
    maxlength: 2000,
    default: ""
  },

  contactPhone: {
    type: String,
    required: true
  },

  image: {
    type: String,
    required: true
  },

  coverImage: {
    type: String
  },

  images: {
    type: [ListingImageSchema],
    default: []
  },

  status: {
    type: String,
    enum: ["ACTIVE", "PENDING", "RESERVED", "SOLD", "INACTIVE"],
    default: "ACTIVE",
    index: true
  },

  email: {
    type: String,
    required: true,
    lowercase: true,
    trim: true
  },

  createdAt: {
    type: Date,
    default: Date.now
  }
}, { timestamps: true });

FarmersListingSchema.index({ status: 1, quantity: 1, createdAt: -1 });
FarmersListingSchema.index({ wastetype: 1, location: 1 });

module.exports = mongoose.model("FarmersListing", FarmersListingSchema);
