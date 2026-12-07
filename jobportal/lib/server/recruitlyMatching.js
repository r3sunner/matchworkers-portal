// R4: link the existing portal candidates (created before the Recruitly import)
// to their Recruitly records. Agreed with Matchworkers (16 Nov): nothing is
// linked automatically (one exception since 5 Dec: same name on the same job
// during an import, see sameJobNameMatch). The portal suggests a match where it can find one and
// staff confirm or reject each candidate on the review screen.
//
// Suggestion source: the same name on the same job in Recruitly. For every
// portal job linked to a Recruitly job (import screen, step 4), that Recruitly
// job is read (one call per job) and each unlinked portal candidate on the
// portal job is compared by name with the people on the Recruitly job. Jobs are
// never paired by JB number: the portal's numbers are its own (checked 18 Nov).
// The number in CV file names is NOT used (not reliable, per Matchworkers).
//
// Server only. Reads Recruitly (GET only), writes the portal (Strapi) only.
import { strapiFetchAll, strapiRequest } from "./portalStrapi.js";
import { referenceChange } from "./recruitlyImportMapping.js";

export const MATCH_STATUS = {
    PENDING: "pending", // has at least one suggestion, waiting for staff
    NONE: "no_suggestion", // nothing found; staff can still link by CA number
    CONFIRMED: "confirmed",
    REJECTED: "rejected",
};

const MATCHES = "/candidate-matches";

// Name compared without accents, case, punctuation or word order:
// "Petrov, Ivan" = "ivan PETROV" = "Iván Petrov".
export function nameKey(name) {
    return String(name || "")
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .split(" ")
        .filter(Boolean)
        .sort()
        .join(" ");
}

// Import (R4): could two names be the same person? Same words in any order,
// without accents, case or punctuation ("Petrov, Ivan" = "Iván PETROV"), or all
// words of the shorter name inside the longer one when it has at least two words
// ("Ivan Petrov" ⊂ "Ivan Georgiev Petrov"). Sends a candidate to "Needs review"
// instead of creating a second copy; links automatically only through
// sameJobNameMatch (same name, unique, on the same job).
export function namesLookAlike(a, b) {
    const x = nameKey(a);
    const y = nameKey(b);
    if (!x || !y) return false;
    if (x === y) return true;
    const [short, long] = x.split(" ").length <= y.split(" ").length ? [x.split(" "), y.split(" ")] : [y.split(" "), x.split(" ")];
    if (short.length < 2) return false;
    const pool = [...long];
    for (const w of short) {
        const at = pool.indexOf(w);
        if (at === -1) return false;
        pool.splice(at, 1);
    }
    return true;
}

// Import: link automatically by name on the same job (Matchworkers, 5 Dec 2026;
// replaces the 16 Nov "never by name" rule for this one case only). When a
// Recruitly job is imported into its linked portal job, a Recruitly candidate is
// linked to the portal candidate already on that portal job with the same or a
// similar name (namesLookAlike), but only when all of these hold:
// - exactly one candidate on the portal job has a name like this, and it is not
//   linked to Recruitly yet (no Recruitly ID, no CA number);
// - exactly one person on the Recruitly job (rejected included) has a name like
//   this: this candidate.
// Anything else (two people with the name on either side, already linked) goes
// to "Needs review" as before.
// jobCandidates: [{ documentId, fullName, recruitlyId, caNumber }] on the portal job
// entries: all Recruitly pipeline entries of the job
// Returns the portal candidate to link, or null.
export function sameJobNameMatch({ fullName, recruitlyId, jobCandidates, entries }) {
    if (!nameKey(fullName) || !recruitlyId) return null;

    const onJob = new Map();
    for (const c of jobCandidates || []) {
        if (c?.documentId && namesLookAlike(c.fullName, fullName)) onJob.set(c.documentId, c);
    }
    if (onJob.size !== 1) return null;
    const [portal] = onJob.values();
    if (String(portal.recruitlyId || "").trim() || String(portal.caNumber || "").trim()) return null;

    const people = new Set();
    for (const e of entries || []) {
        const id = String(e?.candidateId || "");
        if (id && namesLookAlike(e?.candidateName, fullName)) people.add(id);
    }
    if (people.size !== 1 || !people.has(String(recruitlyId))) return null;

    return portal;
}

// Automatic link (same name on the same job) → undo. Before the import changes
// the portal candidate, the fields it can write are read and returned with the
// result row; "Not the same person" sends them back to restore the record.
// Only these fields are ever restored.
export const UNDO_FIELDS = [
    "recruitlyId",
    "caNumber",
    "referenceNumber",
    "previousReference",
    "fullName",
    "firstName",
    "lastName",
    "genderList",
    "nationalityList",
    "shortSummary",
    "numberOfExperience",
    "workingVideoLink",
    "birthDate",
    "maritalStatusList",
    "englishLevelList",
    "currentCompany",
    "previousCompany",
    "currentJobExperiece",
    "previousJobExperiece",
    "miScreeningVideoLink",
    "dateScreeningInterview",
];
export const UNDO_FILES = ["CV", "profileImage"];

const UNDO_ID = /^[A-Za-z0-9_-]{1,100}$/;

// The snapshot comes back from the browser: only known fields and plain values.
// The link itself is always removed, whatever was sent.
export function cleanUndoSnapshot(before) {
    if (!before || typeof before !== "object" || Array.isArray(before)) return null;
    const data = {};
    for (const k of UNDO_FIELDS) {
        const v = before[k];
        if (v === undefined) continue;
        if (v === null || typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 20000)) data[k] = v;
        else return null;
    }
    for (const k of UNDO_FILES) {
        const v = before[k];
        if (v === undefined) continue;
        if (v === null || (Number.isInteger(v) && v > 0)) data[k] = v;
        else return null;
    }
    if (before.job_roles !== undefined) {
        const roles = before.job_roles;
        if (!Array.isArray(roles) || roles.length > 50 || !roles.every((r) => typeof r === "string" && UNDO_ID.test(r))) return null;
        data.job_roles = { set: roles };
    }
    data.recruitlyId = null;
    data.caNumber = null;
    return data;
}

// Pure: suggestions for one job.
// portalCandidates: [{ documentId, fullName }] unlinked candidates on the portal job
// entries: Recruitly pipeline entries of the job with that reference
// takenRecruitlyIds: Set of Recruitly IDs already linked to a portal candidate
// Returns Map(candidateDocumentId → [{ recruitlyId, name, jobRef, reason }]).
export function suggestForJob({ portalCandidates, entries, jobRef, takenRecruitlyIds = new Set() }) {
    const byName = new Map();
    for (const e of entries || []) {
        const id = String(e?.candidateId || "");
        const key = nameKey(e?.candidateName);
        if (!id || !key || takenRecruitlyIds.has(id)) continue;
        const list = byName.get(key) || [];
        if (!list.some((x) => x.recruitlyId === id)) list.push({ recruitlyId: id, name: String(e.candidateName || "").trim() });
        byName.set(key, list);
    }

    const out = new Map();
    for (const c of portalCandidates || []) {
        const found = byName.get(nameKey(c?.fullName)) || [];
        if (!found.length) continue;
        out.set(
            c.documentId,
            found.map((f) => ({
                ...f,
                jobRef,
                reason:
                    found.length > 1
                        ? `Same name on ${jobRef} in Recruitly (${found.length} people with this name on that job – check carefully)`
                        : `Same name on ${jobRef} in Recruitly`,
            }))
        );
    }
    return out;
}

// Pure: adds new suggestions to a row's list, one entry per Recruitly person,
// collecting every job where the name was found.
export function mergeSuggestions(existing, added) {
    const list = Array.isArray(existing) ? existing.map((s) => ({ ...s, jobRefs: [...(s.jobRefs || [s.jobRef].filter(Boolean))] })) : [];
    for (const s of added || []) {
        const same = list.find((x) => x.recruitlyId === s.recruitlyId);
        if (same) {
            if (s.jobRef && !same.jobRefs.includes(s.jobRef)) same.jobRefs.push(s.jobRef);
            same.reason = `Same name on ${same.jobRefs.join(", ")} in Recruitly`;
        } else {
            list.push({ recruitlyId: s.recruitlyId, name: s.name, jobRefs: s.jobRef ? [s.jobRef] : [], reason: s.reason });
        }
    }
    return list;
}

// "114061", "ca 114061", "CA-114061" → "CA-114061"; anything else → "".
export function normalizeCaNumber(value) {
    const m = String(value || "").trim().match(/^(?:ca[\s-]*)?(\d{4,8})$/i);
    return m ? `CA-${m[1]}` : "";
}

// ---------- Strapi side ----------

export async function unlinkedCandidates() {
    return strapiFetchAll("/candidates", {
        filters: { $or: [{ recruitlyId: { $null: true } }, { recruitlyId: { $eq: "" } }] },
        fields: ["documentId", "fullName", "referenceNumber"],
        sort: ["id:asc"],
    });
}

export async function allMatchRows() {
    return strapiFetchAll(MATCHES, { sort: ["id:asc"] });
}

export async function matchRowsFor(candidateDocumentIds) {
    const rows = [];
    for (let i = 0; i < candidateDocumentIds.length; i += 100) {
        const json = await strapiRequest(MATCHES, {
            query: { filters: { candidateDocumentId: { $in: candidateDocumentIds.slice(i, i + 100) } }, pagination: { pageSize: 100 } },
        });
        rows.push(...(Array.isArray(json?.data) ? json.data : []));
    }
    return rows;
}

export function createMatchRow(data) {
    return strapiRequest(MATCHES, { method: "POST", body: { data } });
}

export function updateMatchRow(documentId, data) {
    return strapiRequest(`${MATCHES}/${encodeURIComponent(documentId)}`, { method: "PUT", body: { data } });
}

// Automatic link by an import (same name on the same job) → kept on the
// candidate's review row, so it is listed on the Match Candidates screen
// ("Linked automatically") and can be undone there or from the import result.
// The row is confirmed; its one suggestion carries the Recruitly person and
// autoLink: { jobId, clientDocumentId, jobRef, before } (before = the portal
// record as it was, for the undo). Stored in the existing JSON field: no new
// database column.
// The same is kept for links staff choose on the import screen ("Same person –
// link", "Link selected"): autoLink.kind = "staff"; those stay under "Confirmed"
// and can be undone there too.
export const AUTO_LINK_NOTE = "Linked automatically by an import";
export const STAFF_LINK_NOTE = "Linked on the import screen by staff";

// Any link made by an import that can be undone (automatic or staff choice).
export function importLinkOf(row) {
    if (row?.status !== MATCH_STATUS.CONFIRMED || !Array.isArray(row?.suggestions)) return null;
    return row.suggestions.find((s) => s?.autoLink && s.recruitlyId) || null;
}

// Only the automatic ones (same name on the same job).
export function autoLinkOf(row) {
    const link = importLinkOf(row);
    return link && link.autoLink.kind !== "staff" ? link : null;
}

export async function recordAutoLink({
    candidateDocumentId,
    recruitlyId,
    caNumber,
    recruitlyName,
    jobRef,
    jobId,
    clientDocumentId,
    before,
    by,
    kind = "auto",
    wasOnJob = true,
}) {
    const staff = kind === "staff";
    const [row] = await matchRowsFor([candidateDocumentId]);
    // The same link saved again (sent twice): keep the first copy of the record.
    if (importLinkOf(row)?.recruitlyId === String(recruitlyId)) return;
    const data = {
        status: MATCH_STATUS.CONFIRMED,
        linkedRecruitlyId: String(recruitlyId),
        linkedCaNumber: caNumber || null,
        decidedBy: by || "staff",
        decidedAt: new Date().toISOString(),
        note: staff ? `${STAFF_LINK_NOTE} (${jobRef})` : `${AUTO_LINK_NOTE} (same name on ${jobRef})`,
        suggestions: [
            {
                recruitlyId: String(recruitlyId),
                name: recruitlyName || "",
                jobRefs: [jobRef],
                reason: staff ? `Chosen by staff on ${jobRef}` : `Same name on ${jobRef}`,
                // wasOnJob: false when the link added the portal candidate to the job;
                // the undo then takes them off it again.
                autoLink: {
                    kind: staff ? "staff" : "auto",
                    jobId: String(jobId),
                    clientDocumentId: String(clientDocumentId),
                    jobRef,
                    before,
                    wasOnJob: Boolean(wasOnJob),
                },
            },
        ],
    };
    if (row) await updateMatchRow(row.documentId, data);
    else await createMatchRow({ candidateDocumentId, ...data });
}

// Portal jobs with a reference, with the documentIds of the candidates on them.
export async function portalJobsWithCandidates() {
    const jobs = await strapiFetchAll("/jobs", {
        fields: ["documentId", "referenceNo", "title", "recruitlyJobId"],
        populate: { assignCandidatesToJob: { populate: { candidate: { fields: ["documentId", "fullName", "recruitlyId"] } } } },
        sort: ["id:asc"],
    });
    return jobs
        .filter((j) => String(j?.referenceNo || "").trim())
        .map((j) => ({
            documentId: j.documentId,
            referenceNo: String(j.referenceNo).trim(),
            title: j.title || "",
            recruitlyJobId: j.recruitlyJobId || "",
            candidates: (j.assignCandidatesToJob || [])
                .map((item) => item?.candidate)
                .filter((c) => c?.documentId)
                .map((c) => ({ documentId: c.documentId, fullName: c.fullName || "", recruitlyId: c.recruitlyId || "" })),
        }));
}

// Recruitly IDs (from the list) already linked to a portal candidate.
export async function takenRecruitlyIds(recruitlyIds) {
    const ids = [...new Set((recruitlyIds || []).map(String).filter(Boolean))];
    const taken = new Set();
    for (let i = 0; i < ids.length; i += 100) {
        const json = await strapiRequest("/candidates", {
            query: {
                status: "published",
                filters: { recruitlyId: { $in: ids.slice(i, i + 100) } },
                fields: ["recruitlyId"],
                pagination: { pageSize: 100 },
            },
        });
        for (const c of json?.data || []) if (c?.recruitlyId) taken.add(String(c.recruitlyId));
    }
    return taken;
}

export async function loadCandidate(documentId) {
    const json = await strapiRequest(`/candidates/${encodeURIComponent(documentId)}`, {
        query: { status: "published", fields: ["documentId", "fullName", "referenceNumber", "previousReference", "recruitlyId", "caNumber"] },
    });
    return json?.data || null;
}

// Another portal candidate already holding this Recruitly ID or CA number.
export async function findConflict({ documentId, recruitlyId, caNumber }) {
    const or = [{ recruitlyId: { $eq: recruitlyId } }];
    if (caNumber) or.push({ caNumber: { $eq: caNumber } }, { referenceNumber: { $eq: caNumber } });
    const json = await strapiRequest("/candidates", {
        query: {
            status: "published",
            filters: { $and: [{ documentId: { $ne: documentId } }, { $or: or }] },
            fields: ["documentId", "fullName", "referenceNumber"],
            pagination: { pageSize: 1 },
        },
    });
    return json?.data?.[0] || null;
}

// Links the portal candidate to the Recruitly record: Recruitly ID, CA number,
// and the CA number becomes the shown reference (old CAN_ kept, see referenceChange).
export async function linkCandidate(candidate, { recruitlyId, caNumber }) {
    const data = { recruitlyId: String(recruitlyId), ...referenceChange(candidate, caNumber) };
    if (caNumber) data.caNumber = caNumber;
    await strapiRequest(`/candidates/${encodeURIComponent(candidate.documentId)}`, {
        method: "PUT",
        query: { status: "published" },
        body: { data },
    });
    return data;
}

// Undo of a confirm made on the review screen: link removed, old reference back.
export async function unlinkCandidate(candidate) {
    const data = { recruitlyId: null, caNumber: null };
    if (String(candidate?.previousReference || "").trim()) {
        data.referenceNumber = candidate.previousReference;
        data.previousReference = null;
    } else if (candidate?.caNumber && candidate.referenceNumber === candidate.caNumber) {
        data.referenceNumber = null;
    }
    await strapiRequest(`/candidates/${encodeURIComponent(candidate.documentId)}`, {
        method: "PUT",
        query: { status: "published" },
        body: { data },
    });
    return data;
}
