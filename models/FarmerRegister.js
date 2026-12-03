const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const FarmerRegisterSchema = new Schema({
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
        ref: "FarmerLogin"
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
    collection: "farmerregister",
    timestamps: true
});

module.exports = mongoose.model("FarmerRegister", FarmerRegisterSchema);
