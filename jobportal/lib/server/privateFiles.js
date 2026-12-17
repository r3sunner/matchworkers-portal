// Private documents: files in the storage bucket are private, so a stored
// file address only works with a signed, short-lived link from Strapi.
// The portal never hands out a lasting link: the media proxy asks Strapi for
// a fresh signed link each time a logged-in user opens a file.
import { strapiRequest } from "./portalStrapi.js";

// The part of a file address Strapi stores (no signature query string).
export function storedFileUrl(url) {
    const raw = String(url || "").trim();
    if (!raw) return "";

    if (raw.startsWith("/")) return raw.split("?")[0];

    try {
        const parsed = new URL(raw);
        return `${parsed.origin}${parsed.pathname}`;
    } catch {
        return "";
    }
}

// True when the address is a signed link (it carries an expiring signature).
export function isSignedUrl(url) {
    return /[?&]X-Amz-Signature=/i.test(String(url || ""));
}

// A fresh signed link for a stored file, looked up through Strapi's upload API
// (Strapi signs file links itself when the bucket is private).
// Falls back to the address given when Strapi doesn't know the file
// (e.g. files saved on the admin server itself, or no lookup permission).
export async function freshFileUrl(url, { request = strapiRequest } = {}) {
    const given = String(url || "").trim();
    const stored = storedFileUrl(given);

    if (!stored || stored.startsWith("/")) return given;

    try {
        const files = await request("/upload/files", {
            query: { filters: { url: { $eq: stored } }, pagination: { pageSize: 1 } },
        });
        const list = Array.isArray(files) ? files : files?.data || [];
        const fresh = list[0]?.url;

        return fresh ? String(fresh) : given;
    } catch (error) {
        console.error("[PRIVATE_FILES] Fresh link lookup failed:", error?.status || error?.name || "Error");
        return given;
    }
}

// A signed link straight to storage, carrying the file name the browser should
// use (Strapi /api/file-link, r10). Lets documents open directly from storage
// instead of through the portal server, which was slow for big PDFs.
// Returns { url, name, mime } (url null for files not in the bucket), or null
// when Strapi can't answer (e.g. an older Strapi without the route): the media
// proxy then passes the file through itself as before.
export async function signedFileLink(url, name = "", { request = strapiRequest } = {}) {
    const stored = storedFileUrl(url);
    if (!stored || stored.startsWith("/")) return null;

    try {
        const json = await request("/file-link", { query: { url: stored, name: String(name || "") } });
        if (!json || typeof json !== "object") return null;
        return {
            url: json.url ? String(json.url) : null,
            name: json.name ? String(json.name) : "",
            mime: json.mime ? String(json.mime) : "",
        };
    } catch (error) {
        console.error("[PRIVATE_FILES] Signed link lookup failed:", error?.status || error?.name || "Error");
        return null;
    }
}

// The portal's own address, for links written into notifications and exports.
export function portalBaseUrl(fallback = "") {
    return String(process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_BASE_URL || fallback || "")
        .trim()
        .replace(/\/+$/, "");
}

// Text that is saved or emailed (notifications) must never hold a signed link:
// it would stop working after minutes. Each signed link becomes a portal link
// (login needed, never expires).
export function portalFileLinksInText(value, appBase = portalBaseUrl()) {
    const textValue = String(value ?? "");
    return textValue.replace(/https?:\/\/[^\s"'<>]+[?&]X-Amz-Signature=[^\s"'<>]*/gi, (signed) => {
        const stored = storedFileUrl(signed);
        return stored ? `${appBase}/api/media/proxy/?url=${encodeURIComponent(stored)}` : signed;
    });
}
