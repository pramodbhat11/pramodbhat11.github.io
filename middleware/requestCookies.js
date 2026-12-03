const { parseCookieHeader } = require("../utils/cookies");

module.exports = (req, res, next) => {
    req.cookies = parseCookieHeader(req.headers.cookie || "");
    next();
};
