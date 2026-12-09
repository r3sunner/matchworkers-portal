// Private documents: every CV, passport, document, offer-letter, photo and logo
// link opens through the portal's media proxy, which checks the login and
// fetches a fresh short-lived link. Safe to use in client and server code.
//
// Only stored files are wrapped (full web addresses and /uploads/ paths).
// The portal's own pictures (e.g. /images/default-avatar.jpg), data: and blob:
// previews are returned unchanged.
// A signature query string is dropped: the proxy signs the file again each
// time, so the link in the page never carries a usable storage link.
export function fileLink(url) {
    const s = String(url || "").trim();
    if (!s) return "";
    if (s.startsWith("/api/media/proxy")) return s;

    const isStored = /^https?:\/\//i.test(s) || s.startsWith("/uploads/");
    if (!isStored) return s;

    const plain = /[?&]X-Amz-Signature=/i.test(s) ? s.split("?")[0] : s;
    return `/api/media/proxy/?url=${encodeURIComponent(plain)}`;
}
