function parseCookieHeader(header = "") {
    return header
        .split(";")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .reduce((cookies, entry) => {
            const separatorIndex = entry.indexOf("=");
            if (separatorIndex === -1) {
                return cookies;
            }

            const key = decodeURIComponent(entry.slice(0, separatorIndex).trim());
            const value = decodeURIComponent(entry.slice(separatorIndex + 1).trim());
            cookies[key] = value;
            return cookies;
        }, {});
}

function serializeCookie(name, value, options = {}) {
    const parts = [`${encodeURIComponent(name)}=${encodeURIComponent(value)}`];

    if (options.maxAge !== undefined) {
        parts.push(`Max-Age=${Math.floor(options.maxAge / 1000)}`);
    }

    if (options.domain) {
        parts.push(`Domain=${options.domain}`);
    }

    parts.push(`Path=${options.path || "/"}`);

    if (options.expires) {
        parts.push(`Expires=${options.expires.toUTCString()}`);
    }

    if (options.httpOnly) {
        parts.push("HttpOnly");
    }

    if (options.secure) {
        parts.push("Secure");
    }

    if (options.sameSite) {
        const sameSite = String(options.sameSite);
        parts.push(`SameSite=${sameSite.charAt(0).toUpperCase()}${sameSite.slice(1).toLowerCase()}`);
    }

    return parts.join("; ");
}

function appendSetCookie(res, cookieValue) {
    const existing = res.getHeader("Set-Cookie");
    const cookieName = cookieValue.split("=")[0];

    if (!existing) {
        res.setHeader("Set-Cookie", [cookieValue]);
        return;
    }

    const list = Array.isArray(existing) ? existing : [existing];
    const filtered = list.filter((entry) => String(entry).split("=")[0] !== cookieName);
    res.setHeader("Set-Cookie", [...filtered, cookieValue]);
}

function setCookie(res, name, value, options = {}) {
    appendSetCookie(res, serializeCookie(name, value, options));
}

function clearCookie(res, name, options = {}) {
    setCookie(res, name, "", {
        ...options,
        expires: new Date(0),
        maxAge: 0
    });
}

module.exports = {
    clearCookie,
    parseCookieHeader,
    serializeCookie,
    setCookie
};
