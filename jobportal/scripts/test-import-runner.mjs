// Offline tests for lib/server/importRunner.js (r10: imports take turns).
// Strapi and the import itself are replaced by in-memory fakes
// (scripts/fixtures/), so nothing leaves this machine.
import { register } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

process.env.IMPORT_RUN_RETRY_WAIT_MS = "30";
register("./fixtures/runner-hooks.mjs", import.meta.url);

const runner = await import("../lib/server/importRunner.js");
const { nextInTurn, startRun, stopRun, publicRun, IMPORT_BATCH } = runner;
const db = globalThis.__fakeRuns;
const loopState = globalThis.__recruitlyImportRunner;
const session = { ok: true, user: { email: "staff1@matchworkers.test" } };

function reset() {
    db.rows.length = 0;
    loopState.lastId = null;
    loopState.carriedOn = {};
}

const ids = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
const ok = (body) => ({
    status: 200,
    body: {
        ok: true,
        job: { referenceNo: `JB-${body.jobId}` },
        recruitlyCalls: body.candidateIds.length,
        results: body.candidateIds.map((candidateId) => ({ candidateId, outcome: "created" })),
    },
});

async function finished() {
    while (loopState.loop) await loopState.loop;
}

const row = (id) => db.rows.find((r) => r.documentId === id);

test("nextInTurn: oldest first, then the one after the last served, wrapping round", () => {
    const runs = [{ documentId: "a" }, { documentId: "b" }, { documentId: "c" }];
    assert.equal(nextInTurn([], null), null);
    assert.equal(nextInTurn(runs, null).documentId, "a");
    assert.equal(nextInTurn(runs, "a").documentId, "b");
    assert.equal(nextInTurn(runs, "c").documentId, "a");
    // The run served last has finished: start again from the oldest.
    assert.equal(nextInTurn(runs, "gone").documentId, "a");
});

test("a small import started during a big one does not wait for the big one", async () => {
    reset();
    const calls = [];
    let small = null;
    globalThis.__fakeImport = async (body) => {
        calls.push(body.jobId);
        if (body.jobId === "BIG" && !small) small = await startRun({ session, jobId: "SMALL", clientDocumentId: "c1", candidateIds: ids("s", 2) });
        return ok(body);
    };
    const big = await startRun({ session, jobId: "BIG", clientDocumentId: "c1", candidateIds: ids("b", 4 * IMPORT_BATCH) });
    await finished();

    assert.deepEqual(calls, ["BIG", "SMALL", "BIG", "BIG", "BIG"]);
    const b = row(big.documentId);
    const s = row(small.documentId);
    assert.equal(b.state, "done");
    assert.equal(s.state, "done");
    assert.ok(s.finishedAt <= b.finishedAt, "small import finished first");
    assert.equal(b.position, 4 * IMPORT_BATCH);
    assert.equal(b.results.items.length, 4 * IMPORT_BATCH);
    assert.equal(b.recruitlyCalls, 4 * IMPORT_BATCH);
    assert.equal(s.results.items.length, 2);
    assert.equal(b.portalJobRef, "JB-BIG");
});

test("only the first batch of a run reads the pipeline fresh", async () => {
    reset();
    const fresh = [];
    globalThis.__fakeImport = async (body) => {
        fresh.push(body.freshPipeline);
        return ok(body);
    };
    await startRun({ session, jobId: "J1", clientDocumentId: "c1", candidateIds: ids("x", 3 * IMPORT_BATCH) });
    await finished();
    assert.deepEqual(fresh, [true, false, false]);
});

test("failed candidates are tried again once at the end, without holding up another run", async () => {
    reset();
    const calls = [];
    let other = null;
    globalThis.__fakeImport = async (body) => {
        calls.push(`${body.jobId}:${body.candidateIds.join(",")}`);
        if (body.jobId === "R1" && !other) other = await startRun({ session, jobId: "R2", clientDocumentId: "c1", candidateIds: ids("o", 2 * IMPORT_BATCH) });
        const out = ok(body);
        // r2 fails in the normal batch and works when tried again on its own.
        if (body.jobId === "R1" && body.candidateIds.length > 1) {
            out.body.results = out.body.results.map((r) => (r.candidateId === "r2" ? { candidateId: "r2", outcome: "failed" } : r));
        }
        if (body.jobId === "R1" && body.candidateIds.join() === "r2") out.body.results = [{ candidateId: "r2", outcome: "updated" }];
        return out;
    };
    const run = await startRun({ session, jobId: "R1", clientDocumentId: "c1", candidateIds: ids("r", 3) });
    await finished();

    const r = row(run.documentId);
    assert.equal(r.state, "done");
    assert.equal(r.results.retried, true);
    assert.equal(r.results.items.find((i) => i.candidateId === "r2").outcome, "updated");
    assert.deepEqual(publicRun(r).failedIds, []);
    assert.equal(row(other.documentId).state, "done");
    // The other run's batches went ahead while R1 waited before its retry.
    const retryAt = calls.indexOf("R1:r2");
    assert.ok(retryAt > calls.indexOf("R2:o6,o7,o8,o9,o10"), `retry came after the other run: ${calls.join(" | ")}`);
});

test("still failing after the retry: run is done and shows Retry the N failed", async () => {
    reset();
    globalThis.__fakeImport = async (body) => {
        const out = ok(body);
        out.body.results = out.body.results.map((r) => (r.candidateId === "f1" ? { candidateId: "f1", outcome: "failed" } : r));
        return out;
    };
    const run = await startRun({ session, jobId: "F1", clientDocumentId: "c1", candidateIds: ["f1", "f2"] });
    await finished();
    const r = row(run.documentId);
    assert.equal(r.state, "done");
    assert.deepEqual(publicRun(r).failedIds, ["f1"]);
});

test("stopping one run leaves the other running", async () => {
    reset();
    let second = null;
    let turns = 0;
    let first = null;
    globalThis.__fakeImport = async (body) => {
        turns += 1;
        if (!second) second = await startRun({ session, jobId: "K2", clientDocumentId: "c1", candidateIds: ids("k", 3 * IMPORT_BATCH) });
        if (turns === 3) {
            await stopRun(first.documentId, session);
            // Later than the stop time, as on a real server.
            await new Promise((r) => setTimeout(r, 5));
        }
        return ok(body);
    };
    first = await startRun({ session, jobId: "K1", clientDocumentId: "c1", candidateIds: ids("j", 4 * IMPORT_BATCH) });
    await finished();
    const a = row(first.documentId);
    const b = row(second.documentId);
    assert.equal(a.state, "stopped");
    assert.equal(a.position, 2 * IMPORT_BATCH, "the batch under way when stopped is kept");
    assert.ok(publicRun(a).settled);
    assert.equal(publicRun(a).remainingIds.length, 2 * IMPORT_BATCH);
    assert.equal(b.state, "done");
    assert.equal(b.position, 3 * IMPORT_BATCH);
});

test("a batch that keeps failing stops only that run as failed", async () => {
    reset();
    let other = null;
    globalThis.__fakeImport = async (body) => {
        if (!other) other = await startRun({ session, jobId: "G2", clientDocumentId: "c1", candidateIds: ids("g", 2) });
        if (body.jobId === "G1") return { status: 400, body: { ok: false, error: "Invalid portal client." } };
        return ok(body);
    };
    const run = await startRun({ session, jobId: "G1", clientDocumentId: "c1", candidateIds: ids("h", 3) });
    await finished();
    const r = row(run.documentId);
    assert.equal(r.state, "failed");
    assert.equal(r.lastError, "Invalid portal client.");
    assert.equal(row(other.documentId).state, "done");
});

test("after a restart a running run carries on from its saved position", async () => {
    reset();
    const seen = [];
    globalThis.__fakeImport = async (body) => {
        seen.push(...body.candidateIds);
        return ok(body);
    };
    db.rows.push({
        documentId: "saved1",
        createdAt: 0,
        recruitlyJobId: "S1",
        clientDocumentId: "c1",
        candidateIds: ids("p", 2 * IMPORT_BATCH),
        position: IMPORT_BATCH,
        state: "running",
        results: { job: { referenceNo: "JB-S1" }, items: ids("p", IMPORT_BATCH).map((candidateId) => ({ candidateId, outcome: "created" })) },
        recruitlyCalls: IMPORT_BATCH,
        startedBy: "staff1@matchworkers.test",
    });
    runner.kickRunner();
    await finished();
    const r = row("saved1");
    assert.deepEqual(seen, ids("p", 2 * IMPORT_BATCH).slice(IMPORT_BATCH));
    assert.equal(r.state, "done");
    assert.equal(r.results.items.length, 2 * IMPORT_BATCH);
});

test("a batch that keeps failing does not hold up another run while it waits to try again", async () => {
    reset();
    const calls = [];
    let other = null;
    globalThis.__fakeImport = async (body) => {
        calls.push(body.jobId);
        if (body.jobId === "W1" && !other) other = await startRun({ session, jobId: "W2", clientDocumentId: "c1", candidateIds: ids("w", 3 * IMPORT_BATCH) });
        // Recruitly not answering for W1: 502 every time.
        if (body.jobId === "W1") return { status: 502, body: { ok: false, error: "Recruitly is not answering." } };
        return ok(body);
    };
    const run = await startRun({ session, jobId: "W1", clientDocumentId: "c1", candidateIds: ids("v", 2) });
    await finished();
    const w1 = row(run.documentId);
    const w2 = row(other.documentId);
    assert.equal(w1.state, "failed");
    assert.equal(w1.lastError, "Recruitly is not answering.");
    assert.equal(calls.filter((c) => c === "W1").length, 4, "tried 4 times");
    assert.equal(w2.state, "done");
    // W2's batches ran between W1's tries instead of after them.
    assert.ok(calls.indexOf("W2") < calls.lastIndexOf("W1"), calls.join(" "));
    assert.ok(w2.finishedAt <= w1.finishedAt, "other run finished first");
});

test("a batch that fails once and then works carries on", async () => {
    reset();
    let tries = 0;
    globalThis.__fakeImport = async (body) => {
        tries += 1;
        if (tries === 1) return { status: 502, body: { ok: false, error: "hiccup", recruitlyCalls: 2 } };
        return ok(body);
    };
    const run = await startRun({ session, jobId: "H1", clientDocumentId: "c1", candidateIds: ids("q", IMPORT_BATCH + 2) });
    await finished();
    const r = row(run.documentId);
    assert.equal(r.state, "done");
    assert.equal(r.position, IMPORT_BATCH + 2);
    assert.equal(r.results.items.length, IMPORT_BATCH + 2);
    assert.equal(r.recruitlyCalls, IMPORT_BATCH + 2 + 2, "calls of the failed try are counted");
    assert.equal(r.results.batchTry, undefined);
});

test("after its last batch a run is done at once (no wait for another turn)", async () => {
    reset();
    let small = null;
    const smallStateAtBigCalls = [];
    globalThis.__fakeImport = async (body) => {
        if (body.jobId === "BIG2" && !small) small = await startRun({ session, jobId: "SMALL2", clientDocumentId: "c1", candidateIds: ids("s", 2) });
        if (body.jobId === "BIG2" && small) smallStateAtBigCalls.push(row(small.documentId).state);
        return ok(body);
    };
    await startRun({ session, jobId: "BIG2", clientDocumentId: "c1", candidateIds: ids("b", 3 * IMPORT_BATCH) });
    await finished();
    // BIG2 batch 1 (SMALL2 just queued), SMALL2's only batch, then BIG2 again:
    // by then SMALL2 is already done.
    assert.deepEqual(smallStateAtBigCalls, ["queued", "done", "done"]);
});

test("stopped during its last batch: the run stays stopped (not done)", async () => {
    reset();
    let run = null;
    globalThis.__fakeImport = async (body) => {
        // Staff press Stop while the only batch is under way.
        await stopRun(run.documentId, session);
        await new Promise((r) => setTimeout(r, 5));
        return ok(body);
    };
    run = await startRun({ session, jobId: "L1", clientDocumentId: "c1", candidateIds: ids("l", 3) });
    await finished();
    const r = row(run.documentId);
    assert.equal(r.state, "stopped");
    assert.equal(r.position, 3, "the batch under way is kept");
    assert.equal(r.results.items.length, 3);
    assert.ok(publicRun(r).settled);
});

test("stopped while the failed candidates are tried again: the run stays stopped", async () => {
    reset();
    let run = null;
    globalThis.__fakeImport = async (body) => {
        const out = ok(body);
        if (body.candidateIds.length > 1) {
            out.body.results = out.body.results.map((r) => (r.candidateId === "m2" ? { candidateId: "m2", outcome: "failed" } : r));
        } else {
            await stopRun(run.documentId, session); // Stop during the retry batch
        }
        return out;
    };
    run = await startRun({ session, jobId: "M1", clientDocumentId: "c1", candidateIds: ids("m", 3) });
    await finished();
    assert.equal(row(run.documentId).state, "stopped");
});
