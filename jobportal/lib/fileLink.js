// Private documents: every CV, passport, document, offer-letter, photo and logo
// link opens through the portal's media proxy, which checks the login and
// fetches a fresh short-lived link. Safe to use in client and server code.
//
// Only stored files are wrapped (full web addresses and /uploads/ paths).
// The portal's own pictures (e.g. /images/default-avatar.jpg), data: and blob:
// previews are returned unchanged.
// A signature query string is dropped: the proxy signs the file again each
// time, so the link in the page never carries a usable storage link.
//
// name (optional): the file name the browser uses when the file is downloaded,
// without extension (the stored file's extension is added), e.g. from
// cvFileName(candidate).
export function fileLink(url, name = "") {
    const s = String(url || "").trim();
    if (!s) return "";
    if (s.startsWith("/api/media/proxy")) return s;

    const isStored = /^https?:\/\//i.test(s) || s.startsWith("/uploads/");
    if (!isStored) return s;

    const plain = /[?&]X-Amz-Signature=/i.test(s) ? s.split("?")[0] : s;
    const cleanName = String(name || "").replace(/\s+/g, " ").trim().slice(0, 120);
    return `/api/media/proxy/?url=${encodeURIComponent(plain)}${cleanName ? `&name=${encodeURIComponent(cleanName)}` : ""}`;
}

// Download name for a candidate's CV: "CA-1234 Full Candidate Profile",
// falling back to the portal reference number, then the candidate's name.
export function cvFileName(candidate) {
    // Accepts a candidate, a Strapi entry ({ attributes }) or a Strapi response ({ data }).
    const raw = candidate?.data && typeof candidate.data === "object" ? candidate.data : candidate;
    const c = raw?.attributes || raw || {};
    const who = String(c.caNumber || c.referenceNumber || c.fullName || "").trim();
    return who ? `${who} Full Candidate Profile` : "Full Candidate Profile";
}

// For API answers that pass a Strapi record on as it is: every stored file's
// "url" (and its picture sizes under "formats") becomes a portal link, so the
// answer never carries a storage link. Returns a copy; the input is unchanged.
export function portalLinksDeep(value) {
    if (Array.isArray(value)) return value.map(portalLinksDeep);
    if (!value || typeof value !== "object") return value;

    const out = {};
    for (const [key, item] of Object.entries(value)) {
        out[key] = key === "url" && typeof item === "string" ? fileLink(item) : portalLinksDeep(item);
    }
    return out;
}
