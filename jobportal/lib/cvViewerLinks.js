// Helpers for the portal's CV viewer (app/components/shared/CvViewer.js).

// Only ordinary web and mail links are made clickable.
export function safeLinkUrl(url) {
    try {
        const u = new URL(String(url || ""));
        return ["https:", "http:", "mailto:"].includes(u.protocol) ? u.href : null;
    } catch {
        return null;
    }
}

// A link's box in the PDF (points, origin bottom-left) -> CSS pixels on the
// drawn page (origin top-left). Pages turned by 90/180/270 are handled by the
// viewport's transform.
export function linkBox(rect, transform) {
    const [a, b, c, d, e, f] = transform;
    const apply = (x, y) => [a * x + c * y + e, b * x + d * y + f];
    const [x1, y1] = apply(rect[0], rect[1]);
    const [x2, y2] = apply(rect[2], rect[3]);
    return {
        left: Math.min(x1, x2),
        top: Math.min(y1, y2),
        width: Math.abs(x2 - x1),
        height: Math.abs(y2 - y1),
    };
}

// The same portal file link, loaded through the portal instead of straight
// from storage (used when the browser may not read storage from the page).
export function streamLink(src) {
    return `${src}${src.includes("?") ? "&" : "?"}stream=1`;
}
