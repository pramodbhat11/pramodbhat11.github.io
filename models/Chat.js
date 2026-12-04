const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const chatSchema = new Schema({
    requestId: {
        type: Schema.Types.ObjectId,
        required: true,
        ref: 'Request'
    },
    senderId: {
        type: Schema.Types.ObjectId,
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
    timestamp: {
        type: Date,
        default: Date.now
    }
});

chatSchema.index({ requestId: 1, timestamp: 1 });
chatSchema.index({ requestId: 1, read: 1, senderId: 1 });

module.exports = mongoose.model("Chat", chatSchema);
