// Offline tests for lib/pageAccess.js: where the login form sends each role
// after logging in, and that proxy.js keeps the same page rules.
// Run: node --test scripts/test-page-access.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { getAllowedRoles, getRoleFromUser, homeForRole, safeNextPath } from "../lib/pageAccess.js";
import { register } from "node:module";
import { NextRequest } from "next/server.js";

register("./fixtures/next-server-hook.mjs", import.meta.url);
const { proxy } = await import("../proxy.js");

const HOME = { staff: "/staff/", clients: "/client/", candidates: "/candidate/" };

test("client following a staff link goes to the client home page (no 401)", () => {
    assert.equal(safeNextPath("/staff/candidates/", "clients", HOME.clients), "/client/");
    assert.equal(safeNextPath("/staff/recruitly-import/", "Clients", HOME.clients), "/client/");
    assert.equal(safeNextPath("/jobs/job-list/", "clients", HOME.clients), "/client/");
});

test("candidate following a staff or client link goes to the candidate home page", () => {
    assert.equal(safeNextPath("/staff/", "candidates", HOME.candidates), "/candidate/");
    assert.equal(safeNextPath("/client/", "candidate", HOME.candidates), "/candidate/");
    assert.equal(safeNextPath("/jobs/abc/", "candidates", HOME.candidates), "/candidate/");
});

test("staff following a staff link still lands on that page, query kept", () => {
    assert.equal(safeNextPath("/staff/candidates/", "staff", HOME.staff), "/staff/candidates/");
    assert.equal(
        safeNextPath("/staff/recruitly-import/?job=abc#x", "Staff", HOME.staff),
        "/staff/recruitly-import/?job=abc#x"
    );
});

test("client following a page clients may open still lands on it", () => {
    assert.equal(safeNextPath("/jobs/xyz123/", "clients", HOME.clients), "/jobs/xyz123/");
    assert.equal(safeNextPath("/search-candidates/", "clients", HOME.clients), "/search-candidates/");
    assert.equal(safeNextPath("/candidate/abc/", "clients", HOME.clients), "/candidate/abc/");
});

test("no link, or a link to the login / 401 / home page, goes to the role's home page", () => {
    for (const next of ["", null, undefined, "/", "/login/", "/login/?next=/staff/", "/401/?from=/staff", "/restallcookies/"]) {
        assert.equal(safeNextPath(next, "staff", HOME.staff), "/staff/", String(next));
    }
});

test("links to another website are never followed", () => {
    for (const next of [
        "https://evil.example/",
        "//evil.example/",
        "/\\evil.example/",
        "javascript:alert(1)",
        "staff/candidates",
        " //evil.example",
    ]) {
        assert.equal(safeNextPath(next, "staff", HOME.staff), "/staff/", next);
    }
});

test("unknown role is sent home for protected pages", () => {
    assert.equal(safeNextPath("/staff/", "", "/"), "/");
    assert.equal(safeNextPath("/client/", "authenticated", "/"), "/");
});

test("role is read from the login response user (type first)", () => {
    assert.equal(getRoleFromUser({ type: "Clients", role: { name: "Staff" } }), "clients");
    assert.equal(getRoleFromUser({ role: { name: "Staff" } }), "staff");
    assert.equal(getRoleFromUser(null), "");
});

test("page rules unchanged for proxy.js", () => {
    assert.deepEqual(getAllowedRoles("/staff/client/"), ["staff"]);
    assert.deepEqual(getAllowedRoles("/staff/candidates"), ["staff"]);
    assert.deepEqual(getAllowedRoles("/jobs/job-list/"), ["staff"]);
    assert.deepEqual(getAllowedRoles("/jobs/abc"), ["staff", "clients"]);
    assert.deepEqual(getAllowedRoles("/candidate"), ["candidates"]);
    assert.deepEqual(getAllowedRoles("/candidate/abc"), ["candidates", "staff", "clients"]);
    assert.equal(getAllowedRoles("/filemanager/x.pdf"), null);
});

test("each role's home page is one that role may open", () => {
    assert.equal(homeForRole("staff"), "/staff/");
    assert.equal(homeForRole("clients"), "/client/");
    assert.equal(homeForRole("client"), "/client/");
    assert.equal(homeForRole("candidates"), "/candidate/");
    assert.equal(homeForRole("authenticated"), null);
    assert.equal(homeForRole(""), null);
});

// Page guard (proxy.js) with a logged-in user of each role.
function open(path, user) {
    const headers = user
        ? { cookie: `jp_token=t; jp_user=${encodeURIComponent(JSON.stringify(user))}` }
        : {};
    const res = proxy(new NextRequest(new URL(path, "http://portal.test"), { headers }));
    const location = res.headers.get("location");
    return location ? new URL(location).pathname + new URL(location).search : "next";
}
const client = { type: "clients" };
const candidate = { type: "candidates" };
const staff = { type: "staff" };

test("already logged in: a page for another role sends the user to their own home page, not 401", () => {
    assert.equal(open("/staff/candidates/", client), "/client/");
    assert.equal(open("/staff/recruitly-import/", client), "/client/");
    assert.equal(open("/jobs/job-list/", client), "/client/");
    assert.equal(open("/staff/candidates/", candidate), "/candidate/");
    assert.equal(open("/client/jobs/", candidate), "/candidate/");
    assert.equal(open("/candidate/", staff), "/staff/");
});

test("already logged in: pages the role may open are shown as before", () => {
    assert.equal(open("/staff/candidates/", staff), "next");
    assert.equal(open("/client/jobs/", client), "next");
    assert.equal(open("/candidate/", candidate), "next");
});

test("logged out: still sent to the login page with the link kept; unknown role still 401", () => {
    assert.equal(open("/staff/candidates/?q=1", null), "/login/?next=%2Fstaff%2Fcandidates%2F%3Fq%3D1");
    assert.equal(open("/staff/candidates/", { type: "authenticated" }), "/401/?from=%2Fstaff%2Fcandidates%2F");
});
