const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const orderSchema = new Schema({
    requestId: {
        type: Schema.Types.ObjectId,
        required: true,
        ref: 'Request',
        index: true
    },
    quantity: {
        type: Number,
        min: 0,
        required: false
    },
    pricePerKg: {
        type: Number,
        min: 0,
        required: false
    },
    totalAmount: {
        type: Number,
        min: 0,
        required: false
    },
    deliveryLocation: {
        type: String,
        trim: true,
        maxlength: 300
    },
    preferredDeliveryDate: {
        type: Date
    },
    listingTitle: {
        type: String,
        trim: true
    },
    stockReleased: {
        type: Boolean,
        default: false
    },
    cancelledBy: {
        type: Schema.Types.ObjectId,
        required: false
    },
    cancellationReason: {
        type: String,
        trim: true,
        maxlength: 400
    },
    status: {
        type: String,
        enum: ['ACCEPTED', 'PICKUP_SCHEDULED', 'COMPLETED', 'CANCELLED'],
        default: 'ACCEPTED'
    },
    timeline: [
        {
            status: String,
            timestamp: { type: Date, default: Date.now },
            note: String
        }
    ],
    createdAt: {
        type: Date,
        default: Date.now
    }
}, { timestamps: true });

module.exports = mongoose.model("Order", orderSchema);
