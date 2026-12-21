// Offline tests for /api/candidates/getcandidate/<documentId>: only a
// server-checked login may read a candidate record – staff any record, a
// candidate only their own, clients and logged-out visitors none.
// Run: node --test scripts/test-candidate-access.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./fixtures/session-hooks.mjs", import.meta.url);
process.env.STRAPI_BASE_URL = "http://strapi.test/api";
process.env.STRAPI_TOKEN = "test-token";
const { GET } = await import("../app/api/candidates/getcandidate/[documentId]/route.js");

// Fake Strapi: candidate "own-doc" belongs to user 7, "other-doc" to user 9.
const RECORDS = {
    "own-doc": { id: 1, documentId: "own-doc", fullName: "Test Own", users_permissions_user: { id: 7 }, CV: { url: "/cv-own.pdf" } },
    "other-doc": { id: 2, documentId: "other-doc", fullName: "Test Other", users_permissions_user: { id: 9 }, CV: { url: "/cv-other.pdf" } },
    "nouser-doc": { id: 3, documentId: "nouser-doc", fullName: "Test No User", users_permissions_user: null },
};
let strapiCalls = 0;
globalThis.fetch = async (url) => {
    strapiCalls += 1;
    const id = decodeURIComponent(String(url).split("/candidates/")[1] || "").split("?")[0];
    const rec = RECORDS[id];
    const body = rec ? { data: rec } : { data: null, error: { status: 404, message: "Not Found" } };
    return new Response(JSON.stringify(body), { status: rec ? 200 : 404, headers: { "content-type": "application/json" } });
};

const SESSIONS = {
    loggedOut: { ok: false, status: 401, error: "Unauthorized", user: null, role: "" },
    staff: { ok: true, status: 200, error: "", user: { id: 1 }, role: "staff" },
    candidate7: { ok: true, status: 200, error: "", user: { id: 7 }, role: "candidates" },
    client: { ok: true, status: 200, error: "", user: { id: 5 }, role: "clients" },
};

async function read(session, documentId) {
    globalThis.__testSession = SESSIONS[session];
    const res = await GET(new Request(`http://portal.test/api/candidates/getcandidate/${documentId}/`), { params: Promise.resolve({ documentId }) });
    const json = await res.json();
    return { status: res.status, json, text: JSON.stringify(json) };
}

test("logged out: 401, no data and Strapi not asked", async () => {
    strapiCalls = 0;
    const r = await read("loggedOut", "other-doc");
    assert.equal(r.status, 401);
    assert.equal(strapiCalls, 0);
    assert.doesNotMatch(r.text, /Test Other|cv-other/);
});

test("client: 403 for any candidate, Strapi not asked", async () => {
    strapiCalls = 0;
    for (const id of ["own-doc", "other-doc"]) {
        const r = await read("client", id);
        assert.equal(r.status, 403);
        assert.doesNotMatch(r.text, /Test |cv-/);
    }
    assert.equal(strapiCalls, 0);
});

test("staff: any candidate record, with file links", async () => {
    for (const [id, name] of [["own-doc", "Test Own"], ["other-doc", "Test Other"]]) {
        const r = await read("staff", id);
        assert.equal(r.status, 200);
        assert.equal(r.json.formDefaults.fullName, name);
    }
});

test("staff: missing candidate still says not found (404)", async () => {
    assert.equal((await read("staff", "missing-doc")).status, 404);
});

test("candidate: own record only", async () => {
    const own = await read("candidate7", "own-doc");
    assert.equal(own.status, 200);
    assert.equal(own.json.formDefaults.fullName, "Test Own");
    const other = await read("candidate7", "other-doc");
    assert.equal(other.status, 403);
    assert.doesNotMatch(other.text, /Test Other|cv-other/);
});

test("candidate: record with no linked user, or missing record, is the same 403", async () => {
    for (const id of ["nouser-doc", "missing-doc"]) {
        const r = await read("candidate7", id);
        assert.equal(r.status, 403);
        assert.equal(r.json.error, "Forbidden");
        assert.doesNotMatch(r.text, /Test No User|Not Found/);
    }
});
