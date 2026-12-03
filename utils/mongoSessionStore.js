const session = require("express-session");

class MongoSessionStore extends session.Store {
    constructor(SessionModel) {
        super();
        this.SessionModel = SessionModel;
    }

    async get(sid, callback) {
        let parsed = null;
        try {
            const record = await this.SessionModel.findOne({ sid });

            if (record && record.expiresAt.getTime() > Date.now()) {
                parsed = JSON.parse(record.data);
            }
        } catch (error) {
            return callback(error);
        }

        return callback(null, parsed);
    }

    async set(sid, sessionData, callback) {
        try {
            const expiresAt = sessionData && sessionData.cookie && sessionData.cookie.expires
                ? new Date(sessionData.cookie.expires)
                : new Date(Date.now() + 24 * 60 * 60 * 1000);

            await this.SessionModel.findOneAndUpdate(
                { sid },
                {
                    sid,
                    data: JSON.stringify(sessionData),
                    expiresAt
                },
                { upsert: true, new: true, setDefaultsOnInsert: true }
            );
        } catch (error) {
            return callback && callback(error);
        }

        return callback && callback(null);
    }

    async destroy(sid, callback) {
        try {
            await this.SessionModel.deleteOne({ sid });
        } catch (error) {
            return callback && callback(error);
        }

        return callback && callback(null);
    }

    async touch(sid, sessionData, callback) {
        try {
            const expiresAt = sessionData && sessionData.cookie && sessionData.cookie.expires
                ? new Date(sessionData.cookie.expires)
                : new Date(Date.now() + 24 * 60 * 60 * 1000);

            await this.SessionModel.findOneAndUpdate(
                { sid },
                { expiresAt }
            );
        } catch (error) {
            return callback && callback(error);
        }

        return callback && callback(null);
    }
}

module.exports = MongoSessionStore;
