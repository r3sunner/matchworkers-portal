// Offline tests: candidates deleted from the Recruitly job are taken off the
// portal job only when it is safe (agreed with Matchworkers 27 Nov 2026).
// Run: node --test scripts/test-recruitly-pipeline-gone.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.STRAPI_BASE_URL = "http://strapi.test/api";
process.env.STRAPI_TOKEN = "FAKE-TOKEN";

const { goneFromPipeline, pipelineCandidateIds, sameIds, mergePipeline } = await import("../lib/server/recruitlyJobImport.js");

const e = (...ids) => ids.map((candidateId) => ({ candidateId }));

test("candidate deleted from the Recruitly job is reported as gone", () => {
    assert.deepEqual(goneFromPipeline(["a", "b", "c"], e("a", "c"), true), ["b"]);
});

test("rejected candidates still on the pipeline are not 'gone' (handled as rejected)", () => {
    assert.deepEqual(goneFromPipeline(["a", "b"], [{ candidateId: "a" }, { candidateId: "b", rejected: true }], true), []);
});

test("nothing is gone when the pipeline did not load completely", () => {
    assert.deepEqual(goneFromPipeline(["a", "b"], e("a"), false), []);
});

test("nothing is gone when the pipeline came back empty", () => {
    assert.deepEqual(goneFromPipeline(["a", "b"], [], true), []);
});

test("first import after the update (no list yet) removes nobody", () => {
    assert.deepEqual(goneFromPipeline(undefined, e("a"), true), []);
    assert.deepEqual(goneFromPipeline(null, e("a"), true), []);
    assert.deepEqual(goneFromPipeline([], e("a"), true), []);
});

test("new candidates on the Recruitly job are never gone", () => {
    assert.deepEqual(goneFromPipeline(["a"], e("a", "b", "c"), true), []);
});

test("ids are compared as text", () => {
    assert.deepEqual(goneFromPipeline([123, "456"], e("123"), true), ["456"]);
});

test("stored list = unique, sorted candidate ids of the whole pipeline", () => {
    assert.deepEqual(pipelineCandidateIds([{ candidateId: "b" }, { candidateId: "a" }, { candidateId: "b" }, { candidateId: "" }, {}]), ["a", "b"]);
});

test("sameIds ignores order and duplicates", () => {
    assert.equal(sameIds(["b", "a"], ["a", "b", "a"]), true);
    assert.equal(sameIds(["a"], ["a", "b"]), false);
    assert.equal(sameIds([], undefined), true);
});

test("only candidates on the portal job are removed; hand-added ones stay", () => {
    const items = [
        { candidateProcessList: "Suggested Candidate", candidate: { documentId: "imp1" } },
        { candidateProcessList: "Requested Interview", candidate: { documentId: "hand1" } },
    ];
    const r = mergePipeline(items, [], new Set(["imp1", "not-on-job"]));
    assert.deepEqual(r.removed.map((x) => x.documentId), ["imp1"]);
    assert.deepEqual(r.items.map((x) => x.candidate?.documentId || x.candidate), ["hand1"]);
});
