const crypto = require("crypto");
const { encode } = require("./base64url");

function randomToken(size = 32) {
    return encode(crypto.randomBytes(size));
}

function sha256(value) {
    return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function getEncryptionKey() {
    const source = process.env.AUTH_ENCRYPTION_KEY || process.env.SECRET || process.env.SESSION_SECRET || "";

    if (!source) {
        throw new Error("Missing AUTH_ENCRYPTION_KEY");
    }

    if (/^[a-f0-9]{64}$/i.test(source)) {
        return Buffer.from(source, "hex");
    }

    return crypto.createHash("sha256").update(source).digest();
}

function encryptText(plainText) {
    if (!plainText) {
        return null;
    }

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
    const content = Buffer.concat([cipher.update(String(plainText), "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();

    return {
        iv: iv.toString("hex"),
        tag: tag.toString("hex"),
        content: content.toString("hex")
    };
}

function decryptText(payload) {
    if (!payload || !payload.iv || !payload.tag || !payload.content) {
        return null;
    }

    const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        getEncryptionKey(),
        Buffer.from(payload.iv, "hex")
    );
    decipher.setAuthTag(Buffer.from(payload.tag, "hex"));

    const decrypted = Buffer.concat([
        decipher.update(Buffer.from(payload.content, "hex")),
        decipher.final()
    ]);

    return decrypted.toString("utf8");
}

module.exports = {
    decryptText,
    encryptText,
    randomToken,
    sha256
};
