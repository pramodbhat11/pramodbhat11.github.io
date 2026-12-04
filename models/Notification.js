const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const notificationSchema = new Schema({
    userId: {
        type: Schema.Types.ObjectId,
        required: true,
        refPath: 'userModel'
    },
    userModel: {
        type: String,
        required: true,
        enum: ['FarmerLogin', 'CompanyLogin']
    },
    type: {
        type: String,
        enum: [
            'REQUEST_RECEIVED',
            'REQUEST_ACCEPTED',
            'REQUEST_REJECTED',
            'REQUEST_CANCELLED',
            'COUNTER_OFFER',
            'COUNTER_ACCEPTED',
            'COUNTER_DECLINED',
            'NEW_MESSAGE',
            'ORDER_UPDATE',
            'ORDER_CANCELLED'
        ],
        required: true
    },
    message: {
        type: String,
        required: true
    },
    read: {
        type: Boolean,
        default: false
    },
    relatedId: {
        type: Schema.Types.ObjectId, // RequestId or OrderId
        required: false
    },
    relatedModel: {
        type: String,
        required: false
    },
    link: {
        type: String,
        required: false
    },
    createdAt: {
        type: Date,
        default: Date.now
    }
});

notificationSchema.index({ userId: 1, userModel: 1, read: 1, createdAt: -1 });

module.exports = mongoose.model("Notification", notificationSchema);
