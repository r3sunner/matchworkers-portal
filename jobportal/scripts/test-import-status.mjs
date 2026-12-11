// Offline tests for the import screen "Imported" status (no network).
// Run: node --test scripts/test-import-status.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { recruitlyIdsOnPortalJob } from "../lib/server/recruitlyJobImport.js";

const job = (...candidates) => ({ assignCandidatesToJob: candidates.map((candidate) => ({ candidate })) });

test("no linked portal job: null (status not shown)", async () => {
    assert.equal(await recruitlyIdsOnPortalJob("matcJOB", { find: async () => [] }), null);
});

test("Recruitly IDs of candidates on the portal job", async () => {
    const ids = await recruitlyIdsOnPortalJob("matcJOB", {
        find: async () => [job({ recruitlyId: "matcA" }, { recruitlyId: " matcB " }, { recruitlyId: "" }, null, { data: { recruitlyId: "matcC" } })],
    });
    assert.deepEqual([...ids].sort(), ["matcA", "matcB", "matcC"]);
});

test("empty slot (candidate deleted) is ignored", async () => {
    const ids = await recruitlyIdsOnPortalJob("matcJOB", { find: async () => [{ assignCandidatesToJob: [{ candidate: null }, {}] }] });
    assert.equal(ids.size, 0);
});
