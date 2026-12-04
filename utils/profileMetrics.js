function getCreatedDate(doc) {
    if (!doc) return null;
    if (doc.createdAt) return new Date(doc.createdAt);
    if (doc._id && typeof doc._id.getTimestamp === "function") {
        return doc._id.getTimestamp();
    }
    return null;
}

function computeProfileCompletion(user, role) {
    if (!user) {
        return { percent: 0, missing: [] };
    }

    const checks = role === "CompanyLogin"
        ? [
            { label: "Company name", ok: Boolean(user.companyName && user.companyName.trim()) },
            { label: "Contact person", ok: Boolean(user.ownerName && user.ownerName.trim()) },
            { label: "Industry type", ok: Boolean(user.industryType && user.industryType.trim()) },
            { label: "Location / Address", ok: Boolean(user.address && user.address.trim()) },
            { label: "Contact number", ok: Boolean(user.contactNumber && user.contactNumber.trim()) },
            { label: "Company description", ok: Boolean(user.companyDetails && user.companyDetails.trim()) },
            { label: "Company logo", ok: Boolean(user.picture && user.picture.trim()) }
        ]
        : [
            { label: "Full name", ok: Boolean(user.name && user.name.trim()) },
            { label: "Location / Village", ok: Boolean((user.location && user.location.trim()) || (user.village && user.village.trim())) },
            { label: "Mobile number", ok: Boolean(user.mobileNumber && user.mobileNumber.trim()) },
            { label: "Farm details", ok: Boolean(user.farmDetails && user.farmDetails.trim()) },
            { label: "Profile photo", ok: Boolean(user.picture && user.picture.trim()) }
        ];

    const completed = checks.filter((c) => c.ok).length;
    const percent = Math.round((completed / checks.length) * 100);
    const missing = checks.filter((c) => !c.ok).map((c) => c.label);
    return { percent, missing };
}

function getVisibleContact(user, role, { isOwner = false, hasAcceptedConnection = false } = {}) {
    if (!user) return { email: null, phone: null };
    const privacy = user.privacy || {};
    const canSeeAll = Boolean(isOwner || hasAcceptedConnection);
    const rawEmail = user.email || null;
    const rawPhone = role === "CompanyLogin" ? (user.contactNumber || null) : (user.mobileNumber || null);

    return {
        email: canSeeAll || privacy.showEmail ? rawEmail : null,
        phone: canSeeAll || privacy.showPhone ? rawPhone : null
    };
}

module.exports = {
    getCreatedDate,
    computeProfileCompletion,
    getVisibleContact
};
