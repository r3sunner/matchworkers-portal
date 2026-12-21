// Which role may open which page. Used by proxy.js (before a page is shown)
// and by the login form (where to go after logging in), so both follow the
// same rules. Plain JavaScript only: no Next.js or browser imports.

// More-specific routes must come before broader routes.
export const PAGE_ACCESS = [
    // Client LIST page is staff-only. Trailing slash is normalized.
    { path: "/staff/client", match: "exact", roles: ["staff"] },
    { path: "/staff/agent", match: "exact", roles: ["staff"] },
    // Keep existing access for dynamic child pages. Change roles to ["staff"]
    // when clients must not open /staff/client/<documentId> either.
    //{ path: "/staff/client", match: "children", roles: ["staff", "clients"] },

    { path: "/search-candidates", match: "prefix", roles: ["staff", "clients"] },

    //jobs/job-list/
    { path: "/jobs/job-list", match: "prefix", roles: ["staff"] },
    { path: "/jobs", match: "prefix", roles: ["staff", "clients"] },
    { path: "/jobs", match: "children", roles: ["staff", "clients"] },
    { path: "/client", match: "prefix", roles: ["staff", "clients"] },
    { path: "/candidate", match: "exact", roles: ["candidates"] },
    { path: "/candidate", match: "children", roles: ["candidates", "staff", "clients"] },
    { path: "/staff", match: "prefix", roles: ["staff"] },
];

export function normalizePath(pathname) {
    const path = String(pathname || "/").trim() || "/";
    return path === "/" ? "/" : path.replace(/\/+$/, "");
}

export function normalizeRole(rawRole) {
    const value = String(rawRole || "").trim().toLowerCase();

    if (value === "staff" || value === "staffs") return "staff";
    if (value === "client" || value === "clients") return "clients";
    if (value === "candidate" || value === "candidates") return "candidates";

    return value;
}

export function getRoleFromUser(user) {
    // auth/login/route.js stores role.name in safeUser.type.
    // Read user.type first because Strapi role.type can be "authenticated".
    return normalizeRole(
        user?.type ||
        user?.role?.name ||
        user?.roleRaw?.name ||
        user?.role?.code ||
        user?.roleRaw?.code ||
        user?.role ||
        ""
    );
}

export function isPublicPath(pathname) {
    const path = normalizePath(pathname);

    return (
        path === "/" ||
        path === "/login" ||
        path.startsWith("/login/") ||
        path === "/401" ||
        path.startsWith("/401/") ||
        path === "/404" ||
        path.startsWith("/404/") ||
        path === "/restallcookies" ||
        path.startsWith("/restallcookies/")
    );
}

function pathMatchesRule(pathname, rule) {
    const path = normalizePath(pathname);
    const rulePath = normalizePath(rule.path);

    if (rule.match === "exact") return path === rulePath;
    if (rule.match === "children") return path.startsWith(`${rulePath}/`);

    return path === rulePath || path.startsWith(`${rulePath}/`);
}

// Each role's own home page.
const ROLE_HOME = { staff: "/staff/", clients: "/client/", candidates: "/candidate/" };

// Where to send a logged-in user who opens a page their role may not open
// (e.g. a client following a link to a staff page): their own home page, or
// null if there is none (then the 401 page).
export function homeForRole(role) {
    const home = ROLE_HOME[normalizeRole(role)];
    if (!home) return null;
    return (getAllowedRoles(home) || []).includes(normalizeRole(role)) ? home : null;
}

export function getAllowedRoles(pathname) {
    return PAGE_ACCESS.find((rule) => pathMatchesRule(pathname, rule))?.roles || null;
}

// Where to go after logging in. The page from the login link (?next=) is used
// only if it is a page on this portal that the user's role may open; otherwise
// the role's own home page (fallback). Stops a client who followed a staff
// link from landing on the 401 page, and stops ?next= sending anyone to
// another website.
export function safeNextPath(next, role, fallback = "/") {
    const raw = String(next || "").trim();
    if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return fallback;

    let url;
    try {
        url = new URL(raw, "http://portal.local");
    } catch {
        return fallback;
    }
    if (url.origin !== "http://portal.local") return fallback;

    const path = normalizePath(url.pathname);
    // Never back to the login, 401 or reset pages (or the home page, which only redirects).
    if (path === "/" || isPublicPath(path)) return fallback;

    const allowed = getAllowedRoles(path);
    if (allowed && !allowed.includes(normalizeRole(role))) return fallback;

    return `${url.pathname}${url.search}${url.hash}`;
}
