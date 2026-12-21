// Test-only stand-in for lib/server/recruitlyImport.js: the test decides what
// each batch returns (globalThis.__fakeImport).
export async function importPost(session, body) {
    const out = await globalThis.__fakeImport(body);
    return { ok: out.status === 200, status: out.status, json: async () => out.body };
}
