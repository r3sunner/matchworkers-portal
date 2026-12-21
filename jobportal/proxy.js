import { NextResponse } from "next/server";
import { getAllowedRoles, getRoleFromUser, homeForRole, isPublicPath } from "./lib/pageAccess.js";

// These names exactly match the auth API through lib/auth.js.
const JWT_COOKIE_NAME = process.env.JWT_COOKIE_NAME || "jp_token";
const USER_COOKIE_NAME = process.env.USER_COOKIE_NAME || "jp_user";

function parseUserCookie(rawValue) {
    if (!rawValue) return null;

    const values = [rawValue];
    try {
        const decoded = decodeURIComponent(rawValue);
        if (decoded !== rawValue) values.push(decoded);
    } catch {
        // Cookie may already be decoded.
    }

    for (const value of values) {
        try {
            const parsed = JSON.parse(value);
            if (parsed && typeof parsed === "object") return parsed;
        } catch {
            // Try the next representation.
        }
    }

    return null;
}

function redirectNoStore(url) {
    const response = NextResponse.redirect(url);
    response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
    response.headers.set("Pragma", "no-cache");
    response.headers.set("Expires", "0");
    return response;
}

// Next.js 16: proxy.js runs before the filesystem page is rendered.
export function proxy(request) {
    const { pathname, search } = request.nextUrl;

    if (isPublicPath(pathname)) return NextResponse.next();

    const allowedRoles = getAllowedRoles(pathname);
    if (!allowedRoles) return NextResponse.next();

    const jwt = request.cookies.get(JWT_COOKIE_NAME)?.value || "";
    const user = parseUserCookie(
        request.cookies.get(USER_COOKIE_NAME)?.value || ""
    );

    if (!jwt || !user) {
        const loginUrl = new URL("/login/", request.url);
        loginUrl.searchParams.set("next", `${pathname}${search}`);
        return redirectNoStore(loginUrl);
    }

    const role = getRoleFromUser(user);

    if (!role) {
        const loginUrl = new URL("/login/", request.url);
        loginUrl.searchParams.set("next", `${pathname}${search}`);
        return redirectNoStore(loginUrl);
    }

    if (!allowedRoles.includes(role)) {
        // Logged in, but this page is for another role (e.g. a client opening a
        // staff link): go to the user's own home page instead of the 401 page.
        const home = homeForRole(role);
        if (home) return redirectNoStore(new URL(home, request.url));

        const unauthorizedUrl = new URL("/401/", request.url);
        unauthorizedUrl.searchParams.set("from", pathname);
        return redirectNoStore(unauthorizedUrl);
    }

    return NextResponse.next();
}

export const config = {
    // Page routes only. Secure API routes separately.
    matcher: ["/((?!api/|_next/static|_next/image|favicon.ico|.*\\..*).*)"],
};
