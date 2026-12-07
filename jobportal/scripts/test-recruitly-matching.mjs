// Offline tests for the R4 review-screen suggestions (pure functions only).
// Run: node --test scripts/test-recruitly-matching.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.STRAPI_BASE_URL = "http://strapi.test/api";
process.env.STRAPI_TOKEN = "FAKE-TOKEN";

const { nameKey, namesLookAlike, suggestForJob, mergeSuggestions, normalizeCaNumber, sameJobNameMatch, cleanUndoSnapshot, autoLinkOf, importLinkOf } = await import(
    "../lib/server/recruitlyMatching.js"
);

test("names compared without case, accents, punctuation or word order", () => {
    assert.equal(nameKey("Iván  Petrov"), nameKey("petrov, IVAN"));
    assert.equal(nameKey("Anna-Maria Kovač"), nameKey("kovac anna maria"));
    assert.notEqual(nameKey("Ivan Petrov"), nameKey("Ivan Petrova"));
    assert.equal(nameKey(""), "");
});

const entries = [
    { candidateId: "r1", candidateName: "Ivan Petrov" },
    { candidateId: "r2", candidateName: "Maria Ivanova" },
    { candidateId: "r3", candidateName: "Georgi Dimitrov" },
    { candidateId: "r4", candidateName: "Georgi Dimitrov" },
    { candidateId: "r1", candidateName: "Ivan Petrov" }, // same person listed twice
];

test("same name on the same job → one suggestion with the reason", () => {
    const out = suggestForJob({
        portalCandidates: [{ documentId: "p1", fullName: "PETROV Ivan" }],
        entries,
        jobRef: "JB-1180",
    });
    assert.deepEqual(out.get("p1"), [{ recruitlyId: "r1", name: "Ivan Petrov", jobRef: "JB-1180", reason: "Same name on JB-1180 in Recruitly" }]);
});

test("two people with the same name on the job → both suggested, staff warned", () => {
    const out = suggestForJob({ portalCandidates: [{ documentId: "p3", fullName: "Georgi Dimitrov" }], entries, jobRef: "JB-1180" });
    assert.equal(out.get("p3").length, 2);
    assert.match(out.get("p3")[0].reason, /2 people with this name/);
});

test("no same name → no suggestion (name alone on another job is never used)", () => {
    const out = suggestForJob({ portalCandidates: [{ documentId: "p9", fullName: "Someone Else" }], entries, jobRef: "JB-1180" });
    assert.equal(out.size, 0);
});

test("a Recruitly person already linked to a portal candidate is never suggested again", () => {
    const out = suggestForJob({
        portalCandidates: [{ documentId: "p1", fullName: "Ivan Petrov" }],
        entries,
        jobRef: "JB-1180",
        takenRecruitlyIds: new Set(["r1"]),
    });
    assert.equal(out.size, 0);
});

test("the same person found on two jobs → one suggestion listing both jobs", () => {
    const first = mergeSuggestions([], [{ recruitlyId: "r1", name: "Ivan Petrov", jobRef: "JB-1180", reason: "Same name on JB-1180 in Recruitly" }]);
    const both = mergeSuggestions(first, [{ recruitlyId: "r1", name: "Ivan Petrov", jobRef: "JB-1190", reason: "Same name on JB-1190 in Recruitly" }]);
    assert.equal(both.length, 1);
    assert.deepEqual(both[0].jobRefs, ["JB-1180", "JB-1190"]);
    assert.equal(both[0].reason, "Same name on JB-1180, JB-1190 in Recruitly");
    const again = mergeSuggestions(both, [{ recruitlyId: "r1", name: "Ivan Petrov", jobRef: "JB-1180" }]);
    assert.deepEqual(again[0].jobRefs, ["JB-1180", "JB-1190"], "no duplicate job");
});

test("CA number typed in any common form", () => {
    assert.equal(normalizeCaNumber("114061"), "CA-114061");
    assert.equal(normalizeCaNumber("ca 114061"), "CA-114061");
    assert.equal(normalizeCaNumber(" CA-114061 "), "CA-114061");
    assert.equal(normalizeCaNumber("CAN_57"), "");
    assert.equal(normalizeCaNumber("Ivan"), "");
    assert.equal(normalizeCaNumber(""), "");
});

// ---- Import: same person, name written differently → "Needs review" ----
test("import name check: word order, accents, case and punctuation do not matter", () => {
    assert.equal(namesLookAlike("Ivan Petrov", "Petrov Ivan"), true);
    assert.equal(namesLookAlike("Ivan Petrov", "Iván PETROV"), true);
    assert.equal(namesLookAlike("Petrov, Ivan", "ivan petrov"), true);
});

test("import name check: an added middle name still counts as alike", () => {
    assert.equal(namesLookAlike("Ivan Petrov", "Ivan Georgiev Petrov"), true);
    assert.equal(namesLookAlike("Maria Elena Lopez Garcia", "Maria Lopez"), true);
});

test("import name check: different people are not flagged", () => {
    assert.equal(namesLookAlike("Ivan Petrov", "Ivan Ivanov"), false, "same first name only");
    assert.equal(namesLookAlike("Ivan Petrov", "Petra Ivanova"), false);
    assert.equal(namesLookAlike("Ivan", "Ivan Petrov"), false, "one-word name never matched on part of a longer name");
    assert.equal(namesLookAlike("Ivan Ivan", "Ivan Petrov"), false, "a repeated word must appear twice");
});

test("import name check: empty names never match", () => {
    assert.equal(namesLookAlike("", "Ivan Petrov"), false);
    assert.equal(namesLookAlike(null, null), false);
    assert.equal(namesLookAlike("Ivan", "ivan"), true, "same single name, exact");
});

// ---------- Automatic link: same name on the same job (5 Dec 2026) ----------

const jobEntries = [
    { candidateId: "r1", candidateName: "Ivan Petrov" },
    { candidateId: "r2", candidateName: "Georgi Dimitrov" },
    { candidateId: "r3", candidateName: "Georgi Dimitrov" },
    { candidateId: "r4", candidateName: "Maria Ivanova" },
];

test("auto-link: unique name on both sides, portal candidate not linked → linked", () => {
    const portal = sameJobNameMatch({
        fullName: "Ivan Petrov",
        recruitlyId: "r1",
        jobCandidates: [
            { documentId: "p1", fullName: "PETROV, Iván" },
            { documentId: "p2", fullName: "Maria Ivanova", recruitlyId: "r4" },
        ],
        entries: jobEntries,
    });
    assert.equal(portal?.documentId, "p1");
});

test("auto-link: middle name on one side still counts as the same name", () => {
    const portal = sameJobNameMatch({
        fullName: "Ivan Georgiev Petrov",
        recruitlyId: "r9",
        jobCandidates: [{ documentId: "p1", fullName: "Ivan Petrov" }],
        entries: [{ candidateId: "r9", candidateName: "Ivan Georgiev Petrov" }],
    });
    assert.equal(portal?.documentId, "p1");
});

test("auto-link: two people with the name in Recruitly → no link (review)", () => {
    const portal = sameJobNameMatch({
        fullName: "Georgi Dimitrov",
        recruitlyId: "r2",
        jobCandidates: [{ documentId: "p1", fullName: "Georgi Dimitrov" }],
        entries: jobEntries,
    });
    assert.equal(portal, null);
});

test("auto-link: two portal candidates with the name on the job → no link", () => {
    const portal = sameJobNameMatch({
        fullName: "Ivan Petrov",
        recruitlyId: "r1",
        jobCandidates: [
            { documentId: "p1", fullName: "Ivan Petrov" },
            { documentId: "p2", fullName: "Petrov Ivan" },
        ],
        entries: jobEntries,
    });
    assert.equal(portal, null);
});

test("auto-link: portal candidate already linked (Recruitly ID or CA number) → no link", () => {
    for (const linked of [{ recruitlyId: "rX" }, { caNumber: "CA-100001" }]) {
        const portal = sameJobNameMatch({
            fullName: "Ivan Petrov",
            recruitlyId: "r1",
            jobCandidates: [{ documentId: "p1", fullName: "Ivan Petrov", ...linked }],
            entries: jobEntries,
        });
        assert.equal(portal, null);
    }
});

test("auto-link: a linked and an unlinked portal candidate with the name → no link", () => {
    const portal = sameJobNameMatch({
        fullName: "Ivan Petrov",
        recruitlyId: "r1",
        jobCandidates: [
            { documentId: "p1", fullName: "Ivan Petrov", recruitlyId: "rX" },
            { documentId: "p2", fullName: "Ivan Petrov" },
        ],
        entries: jobEntries,
    });
    assert.equal(portal, null);
});

test("auto-link: not on the Recruitly job, no name or no match → no link", () => {
    const base = { jobCandidates: [{ documentId: "p1", fullName: "Ivan Petrov" }], entries: jobEntries };
    assert.equal(sameJobNameMatch({ ...base, fullName: "Ivan Petrov", recruitlyId: "r7" }), null);
    assert.equal(sameJobNameMatch({ ...base, fullName: "", recruitlyId: "r1" }), null);
    assert.equal(sameJobNameMatch({ ...base, fullName: "Ivan", recruitlyId: "r1" }), null);
    assert.equal(sameJobNameMatch({ ...base, fullName: "Olga Petrova", recruitlyId: "r1" }), null);
});

test("undo snapshot: known fields restored, link always removed, roles set", () => {
    const data = cleanUndoSnapshot({
        recruitlyId: "should-not-stay",
        caNumber: "CA-1",
        referenceNumber: "CAN_77",
        previousReference: null,
        fullName: "Ivan Petrov",
        numberOfExperience: 4,
        CV: 12,
        profileImage: null,
        job_roles: ["abc123"],
        role: "admin", // unknown: ignored
    });
    assert.deepEqual(data, {
        recruitlyId: null,
        caNumber: null,
        referenceNumber: "CAN_77",
        previousReference: null,
        fullName: "Ivan Petrov",
        numberOfExperience: 4,
        CV: 12,
        profileImage: null,
        job_roles: { set: ["abc123"] },
    });
});

test("undo snapshot: odd values refused", () => {
    assert.equal(cleanUndoSnapshot(null), null);
    assert.equal(cleanUndoSnapshot([]), null);
    assert.equal(cleanUndoSnapshot({ fullName: { $ne: 1 } }), null);
    assert.equal(cleanUndoSnapshot({ CV: "12" }), null);
    assert.equal(cleanUndoSnapshot({ CV: -1 }), null);
    assert.equal(cleanUndoSnapshot({ job_roles: "abc" }), null);
    assert.equal(cleanUndoSnapshot({ job_roles: ["a/b"] }), null);
});

test("autoLinkOf: only confirmed rows holding an automatic link", () => {
    const auto = { recruitlyId: "r1", name: "Ivan Petrov", autoLink: { jobId: "j1", before: {} } };
    assert.equal(autoLinkOf({ status: "confirmed", suggestions: [auto] }), auto);
    assert.equal(autoLinkOf({ status: "no_suggestion", suggestions: [auto] }), null);
    assert.equal(autoLinkOf({ status: "confirmed", suggestions: [{ recruitlyId: "r1", name: "x" }] }), null);
    assert.equal(autoLinkOf({ status: "confirmed", suggestions: null }), null);
    assert.equal(autoLinkOf(null), null);
});

test("importLinkOf: automatic and staff links; autoLinkOf only automatic", () => {
    const staff = { recruitlyId: "r2", name: "Maria Ivanova", autoLink: { kind: "staff", jobId: "j1", before: {} } };
    const row = { status: "confirmed", suggestions: [staff] };
    assert.equal(importLinkOf(row), staff);
    assert.equal(autoLinkOf(row), null);
    assert.equal(importLinkOf({ status: "rejected", suggestions: [staff] }), null);
});
