const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const requestSchema = new Schema({
    senderId: {
        type: Schema.Types.ObjectId,
        required: true,
        refPath: 'senderModel'
    },
    senderModel: {
        type: String,
        required: true,
        enum: ['FarmerLogin', 'CompanyLogin']
    },
    receiverId: {
        type: Schema.Types.ObjectId,
        required: true,
        refPath: 'receiverModel'
    },
    receiverModel: {
        type: String,
        required: true,
        enum: ['FarmerLogin', 'CompanyLogin']
    },
    listingId: {
        type: Schema.Types.ObjectId,
        required: false,
        refPath: 'listingModel'
    },
    listingModel: {
        type: String,
        required: false,
        enum: ['FarmersListing', 'CompanyListing']
    },
    message: {
        type: String,
        required: false
    },
    requestedQuantity: {
        type: Number,
        min: 0,
        required: false
    },
    acceptedQuantity: {
        type: Number,
        min: 0,
        required: false
    },
    offeredPrice: {
        type: Number,
        min: 0,
        required: false
    },
    estimatedTotal: {
        type: Number,
        min: 0,
        required: false
    },
    deliveryLocation: {
        type: String,
        trim: true,
        maxlength: 300,
        required: false
    },
    preferredDeliveryDate: {
        type: Date,
        required: false
    },
    counterOffer: {
        quantity: { type: Number, min: 0 },
        pricePerKg: { type: Number, min: 0 },
        estimatedTotal: { type: Number, min: 0 },
        note: { type: String, trim: true, maxlength: 500 },
        offeredAt: { type: Date }
    },
    listingSnapshot: {
        title: { type: String, trim: true },
        pricePerKg: { type: Number, min: 0 },
        location: { type: String, trim: true }
    },
    history: [
        {
            actorRole: { type: String, enum: ['farmer', 'company', 'system'] },
            action: { type: String, required: true },
            quantity: { type: Number, min: 0 },
            pricePerKg: { type: Number, min: 0 },
            note: { type: String, trim: true, maxlength: 500 },
            timestamp: { type: Date, default: Date.now }
        }
    ],
    status: {
        type: String,
        enum: ['PENDING', 'COUNTER_OFFERED', 'ACCEPTED', 'REJECTED', 'CANCELLED'],
        default: 'PENDING'
    },
    createdAt: {
        type: Date,
        default: Date.now
    }
}, { timestamps: true });

requestSchema.index({ senderId: 1, createdAt: -1 });
requestSchema.index({ receiverId: 1, status: 1, createdAt: -1 });
requestSchema.index({ listingId: 1, status: 1 });

module.exports = mongoose.model("Request", requestSchema);
