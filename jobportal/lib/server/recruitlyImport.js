// Recruitly import logic, used by POST /api/recruitly/import/ (review-row
// decisions, undo) and by the server-side import runner (importRunner.js).
// Callers check the staff session first.
// Imports ticked candidates from one Recruitly job into the portal (R1, R4).
// Body: { "jobId": "<Recruitly job id>", "candidateIds": ["<Recruitly candidate id>", ...] }
// Undo of an automatic link ("Not the same person" on the import result or on
// the Match Candidates screen, "Linked automatically"):
//   { jobId, clientDocumentId, undoLink: { candidateId, portalDocumentId } }
//   puts the portal candidate back as it was before the import (details, files,
//   reference; link removed) and imports the Recruitly candidate as a new one.
//   The record "as it was" is read from the candidate's review row (saved at
//   the import); the copy the import result holds is used only if that row
//   could not be saved.
//
// Rules:
// - Recruitly is only read (GET). The portal is the only thing written.
// - The pipeline is re-read here; only entries the stage mapping shows are
//   imported, whatever the browser sent.
// - No duplicates: an existing portal candidate is found by Recruitly ID, CA
//   number, login email or mobile and updated. Anything uncertain (same or
//   similar name only – word order, accents, a middle name –, several matches,
//   already linked to another Recruitly record) is NOT created and is returned
//   as "review". One exception (Matchworkers, 5 Dec 2026): the same name on the
//   same job, unique on both sides and not linked yet, is linked automatically
//   (sameJobNameMatch) and shown as "linked automatically" in the result.
// - The portal job is the one linked to the Recruitly job (staff link it, or
//   create a new one, in step 4 before candidates are shown; never matched by
//   JB number: the portal's numbers are its own). Not linked: created on the
//   first import if the client has no unlinked portal job, else nothing imported;
//   candidates are added with their mapped stage, re-imports update the
//   stage, and candidates now rejected / placement ended are taken off the job
//   (record and files kept). Offer letters and chats on the job are kept.
import { NextResponse } from "next/server";
import {
    RecruitlyError,
    createCallCounter,
    friendlyRecruitlyMessage,
    getCandidate,
    getJob,
    jobPipelineForImport,
    listCandidateFiles,
    listJobsCached,
    placementsForJob,
    mapLimit,
    toImportCandidate,
} from "@/lib/server/recruitly";
import { ACTION, mapPipelineEntry, placementStatusFor } from "@/lib/server/recruitlyStages";
import { loadStageLookup } from "@/lib/server/recruitlyStageMap";
import { PortalStrapiError, strapiDeleteFile, strapiFetchAll, strapiRequest } from "@/lib/server/portalStrapi";
import { RECRUITLY_FILE_TAG, syncCandidateFiles } from "@/lib/server/recruitlyFiles";
import { normalizeEmail, phoneDigits, referenceChange, samePhone, toPortalCandidate } from "@/lib/server/recruitlyImportMapping";
import {
    AUTO_LINK_NOTE,
    MATCH_STATUS,
    UNDO_FIELDS,
    UNDO_FILES,
    autoLinkOf,
    cleanUndoSnapshot,
    importLinkOf,
    matchRowsFor,
    namesLookAlike,
    recordAutoLink,
    sameJobNameMatch,
    updateMatchRow,
} from "@/lib/server/recruitlyMatching";
import {
    JobImportError,
    documentIdsForRecruitlyIds,
    findOrCreatePortalJob,
    loadClient,
    mergePipeline,
    saveJobFields,
    goneFromPipeline,
    pipelineCandidateIds,
    sameIds,
    withJobQueue,
} from "@/lib/server/recruitlyJobImport";

const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

const STAGE_LABEL = {
    "Suggested Candidate": "Suggested",
    "Shortlisted Candidate": "Shortlisted",
    "Requested Interview": "Requested Interview",
    Interviewed: "Interviewed",
    "Hired Candidate": "Offered",
    Immigration: "Immigration",
    Placed: "Placed",
};
const MAX_PER_IMPORT = 50;

const CANDIDATE_FIELDS = ["documentId", "fullName", "recruitlyId", "caNumber", "mobile", "referenceNumber", "previousReference", "nationalityList"];

function summaryOf(c) {
    return {
        documentId: c?.documentId || null,
        fullName: c?.fullName || "",
        reference: c?.caNumber || c?.referenceNumber || "",
        nationality: c?.nationalityList || "",
    };
}

// Review list: the portal jobs each possible match is on (one request for all).
// Returns Map(candidate documentId → ["JB-1311", ...]).
async function jobsOfCandidates(documentIds) {
    const ids = [...new Set(documentIds.filter(Boolean))];
    const out = new Map();
    for (let i = 0; i < ids.length; i += 50) {
        const part = ids.slice(i, i + 50);
        const jobs = await strapiFetchAll("/jobs", {
            filters: { assignCandidatesToJob: { candidate: { documentId: { $in: part } } } },
            fields: ["documentId", "referenceNo", "title"],
            populate: { assignCandidatesToJob: { populate: { candidate: { fields: ["documentId"] } } } },
        });
        for (const job of jobs) {
            const label = String(job?.referenceNo || job?.title || "").trim();
            if (!label) continue;
            for (const item of job.assignCandidatesToJob || []) {
                const id = item?.candidate?.documentId;
                if (!id || !part.includes(id)) continue;
                const list = out.get(id) || [];
                if (!list.includes(label)) list.push(label);
                out.set(id, list);
            }
        }
    }
    return out;
}

async function findCandidates(filters) {
    const json = await strapiRequest("/candidates", {
        query: {
            status: "published",
            filters,
            fields: CANDIDATE_FIELDS,
            populate: { users_permissions_user: { fields: ["email"] } },
            pagination: { page: 1, pageSize: 10 },
        },
    });
    return Array.isArray(json?.data) ? json.data : [];
}

// Recruitly profile + file list read by an import, kept for an hour in this
// server process. Used only when staff decide a review row (Same person – link,
// Link selected, Import as new, undo), so linking hundreds of rows does not read
// every profile from Recruitly again (30 requests a minute, 10,000 a day shared
// with Matchworkers' other uses). A normal import always reads fresh.
const PROFILE_TTL_MS = 60 * 60 * 1000;
const PROFILE_CACHE_MAX = 5000;
const recentProfiles = (globalThis.__recruitlyRecentProfiles ??= new Map());

function rememberProfile(candidateId, read) {
    recentProfiles.delete(candidateId);
    recentProfiles.set(candidateId, { ...read, at: Date.now() });
    while (recentProfiles.size > PROFILE_CACHE_MAX) recentProfiles.delete(recentProfiles.keys().next().value);
}

function recentProfile(candidateId) {
    const hit = recentProfiles.get(candidateId);
    if (!hit) return null;
    if (Date.now() - hit.at > PROFILE_TTL_MS) {
        recentProfiles.delete(candidateId);
        return null;
    }
    return { profile: hit.profile, files: hit.files };
}

// Automatic link → undo: the record before the import (see cleanUndoSnapshot).
async function loadForUndo(documentId) {
    const json = await strapiRequest(`/candidates/${encodeURIComponent(documentId)}`, {
        query: {
            status: "published",
            fields: UNDO_FIELDS,
            populate: { CV: { fields: ["id", "caption"] }, profileImage: { fields: ["id", "caption"] }, job_roles: { fields: ["documentId"] } },
        },
    });
    return json?.data || null;
}

async function undoSnapshot(documentId) {
    const c = await loadForUndo(documentId);
    if (!c) return null;
    const before = {};
    for (const k of UNDO_FIELDS) before[k] = c[k] ?? null;
    for (const k of UNDO_FILES) before[k] = c[k]?.id ?? null;
    before.job_roles = (c.job_roles || []).map((r) => r?.documentId).filter(Boolean);
    return before;
}

// All portal candidates' names, read once per import request and only when a
// candidate is not found by Recruitly ID, CA number, email or mobile.
function portalNameList() {
    let rows = null;
    return async () => {
        if (!rows) rows = strapiFetchAll("/candidates", { fields: ["documentId", "fullName", "caNumber", "referenceNumber", "nationalityList"] });
        return rows;
    };
}

// Returns { kind: "match", candidate, by } | { kind: "review", reason, possible } | { kind: "none" }
// allowNew: staff confirmed on the review list that this is a different person
// from the similar-named portal candidate ("Import as new candidate"). Only the
// name check is skipped; Recruitly ID, CA number, email and mobile still match.
// sameJob: { jobCandidates, entries, jobRef } for the automatic link by name on
// the same job (sameJobNameMatch).
async function findExisting(data, { email, mobile, loadPortalNames, allowNew = false, sameJob = null }) {
    const steps = [];
    if (data.recruitlyId) steps.push({ by: "Recruitly ID", filters: { recruitlyId: { $eq: data.recruitlyId } } });
    if (data.caNumber) steps.push({ by: "CA number", filters: { caNumber: { $eq: data.caNumber } } });
    if (email) steps.push({ by: "email", filters: { users_permissions_user: { email: { $eqi: email } } } });

    const digits = phoneDigits(mobile);
    if (digits.length >= 7) {
        steps.push({
            by: "mobile",
            filters: { mobile: { $contains: digits.slice(-4) } },
            keep: (c) => samePhone(c?.mobile, mobile),
        });
    }

    for (const step of steps) {
        const rows = (await findCandidates(step.filters)).filter(step.keep || (() => true));
        if (rows.length === 0) continue;

        if (rows.length > 1) {
            return {
                kind: "review",
                reason: `${rows.length} portal candidates match by ${step.by}`,
                possible: rows.map(summaryOf),
            };
        }

        const found = rows[0];
        const otherRecruitly = found.recruitlyId && found.recruitlyId !== data.recruitlyId;
        const otherCa = found.caNumber && data.caNumber && found.caNumber !== data.caNumber;
        if (otherRecruitly || otherCa) {
            // Same Recruitly record, different CA number: say which numbers clash
            // (staff correct one side, then import again).
            return {
                kind: "review",
                reason: otherRecruitly
                    ? `Matches by ${step.by}, but that portal candidate is linked to another Recruitly record`
                    : `CA number differs: portal ${found.caNumber}, Recruitly ${data.caNumber}`,
                possible: [summaryOf(found)],
            };
        }

        return { kind: "match", candidate: found, by: step.by };
    }

    // Same name on the same job, unique on both sides, not linked yet: linked
    // automatically (Matchworkers, 5 Dec 2026). Re-read so the check uses the
    // record as it is now.
    if (data.fullName && sameJob && !allowNew) {
        const portal = sameJobNameMatch({
            fullName: data.fullName,
            recruitlyId: data.recruitlyId,
            jobCandidates: sameJob.jobCandidates,
            entries: sameJob.entries,
        });
        if (portal) {
            const [found] = await findCandidates({ documentId: { $eq: portal.documentId } });
            if (found && !found.recruitlyId && !found.caNumber) {
                return { kind: "match", candidate: found, by: `same name on ${sameJob.jobRef}`, autoLinked: true };
            }
        }
    }

    // Same or similar name only (word order, accents, a middle name), anywhere
    // else: never linked automatically, never created; staff decide on the review list.
    if (data.fullName && loadPortalNames && !allowNew) {
        const alike = (await loadPortalNames()).filter((c) => namesLookAlike(c?.fullName, data.fullName));
        if (alike.length > 0) {
            const exact = alike.every((c) => String(c?.fullName || "").trim().toLowerCase() === String(data.fullName).trim().toLowerCase());
            return {
                kind: "review",
                nameOnly: true,
                reason: exact
                    ? "A portal candidate with the same name exists (name only, not linked automatically)"
                    : "A portal candidate with a similar name exists (name only, not linked automatically)",
                possible: alike.slice(0, 10).map(summaryOf),
            };
        }
    }

    return { kind: "none" };
}

// Review list → "Same person – link": staff chose the portal candidate this
// Recruitly candidate is. That candidate is updated and linked (Recruitly ID, CA
// number as reference, old reference kept), as a match by email would be.
// Refused if it is linked to another Recruitly record, or another portal
// candidate already holds this Recruitly ID or CA number.
async function chosenMatch(portalDocumentId, data) {
    const [chosen] = await findCandidates({ documentId: { $eq: portalDocumentId } });
    if (!chosen) return { kind: "review", reason: "The chosen portal candidate was not found; reload and check", possible: [] };
    if (chosen.recruitlyId && chosen.recruitlyId !== data.recruitlyId) {
        return { kind: "review", reason: "The chosen portal candidate is linked to another Recruitly record", possible: [summaryOf(chosen)] };
    }
    if (chosen.caNumber && data.caNumber && chosen.caNumber !== data.caNumber) {
        return { kind: "review", reason: "The chosen portal candidate has a different CA number", possible: [summaryOf(chosen)] };
    }
    const or = [{ recruitlyId: { $eq: data.recruitlyId } }];
    if (data.caNumber) or.push({ caNumber: { $eq: data.caNumber } });
    const others = (await findCandidates({ $or: or })).filter((c) => c.documentId !== chosen.documentId);
    if (others.length) {
        return {
            kind: "review",
            reason: "Another portal candidate already has this Recruitly record or CA number",
            possible: others.map(summaryOf),
        };
    }
    return { kind: "match", candidate: chosen, by: "staff choice (same person)", undoable: true };
}

async function findJobRole(title, cache) {
    const key = String(title || "").trim().toLowerCase();
    if (!key) return null;
    if (cache.has(key)) return cache.get(key);

    const json = await strapiRequest("/job-roles", {
        query: { filters: { title: { $eqi: String(title).trim() } }, fields: ["documentId", "title"], pagination: { pageSize: 2 } },
    });
    const rows = Array.isArray(json?.data) ? json.data : [];
    const id = rows.length === 1 ? rows[0].documentId : null;
    cache.set(key, id);
    return id;
}

async function saveCandidate(existing, data) {
    if (existing) {
        const json = await strapiRequest(`/candidates/${encodeURIComponent(existing.documentId)}`, {
            method: "PUT",
            query: { status: "published" },
            body: { data },
        });
        return { documentId: json?.data?.documentId || existing.documentId, id: json?.data?.id ?? existing.id };
    }

    const json = await strapiRequest("/candidates", {
        method: "POST",
        query: { status: "published" },
        body: { data },
    });
    return { documentId: json?.data?.documentId || null, id: json?.data?.id ?? null };
}

async function importOne({ candidateId, entry, mapped, profile, roleCache, counter, loadPortalNames, allowNew = false, linkTo = "", sameJob = null }) {
    const base = { candidateId, name: entry?.candidateName || "", reference: "", notes: [] };

    if (!profile) return { ...base, outcome: "skipped", reason: "Not found in Recruitly" };

    const source = toImportCandidate(profile);
    const { data, notes } = toPortalCandidate(source);
    base.reference = data.caNumber || "";
    base.name = data.fullName || base.name;
    base.notes.push(...notes);

    if (!data.recruitlyId) return { ...base, outcome: "skipped", reason: "Recruitly record has no ID" };

    const match = linkTo
        ? await chosenMatch(linkTo, data)
        : await findExisting(data, { email: normalizeEmail(source.email), mobile: source.mobile, loadPortalNames, allowNew, sameJob });
    if (match.kind === "review") {
        // nameOnly: the screen offers "Same person – link" / "Import as new candidate".
        // Recruitly nationality: shown next to the portal candidate's to compare.
        return {
            ...base,
            outcome: "review",
            reason: match.reason,
            possibleMatches: match.possible,
            nameOnly: Boolean(match.nameOnly),
            nationality: data.nationalityList || "",
        };
    }
    // Shown on the result row as "Linked automatically to …" with the undo button.
    if (match.autoLinked) base.autoLinked = true;

    const roleId = await findJobRole(source.jobTitle, roleCache);
    if (roleId) data.job_roles = { connect: [roleId] };
    else if (source.jobTitle) base.notes.push(`Job role "${source.jobTitle}" not found in the portal; left blank`);

    const existing = match.kind === "match" ? match.candidate : null;
    // Automatic or staff-chosen link: the record as it was, for "Not the same person"
    // (undo). Only when this links them now: a candidate already linked to this
    // Recruitly person (e.g. the same link sent twice) keeps the first copy.
    const linkingNow = match.autoLinked || (match.undoable && !String(existing?.recruitlyId || "").trim());
    const undo = linkingNow ? await undoSnapshot(existing.documentId) : null;

    // R4: the CA number becomes the reference shown everywhere; the old one is kept.
    const reference = referenceChange(existing, data.caNumber);
    Object.assign(data, reference);
    if (existing && reference.referenceNumber && existing.referenceNumber) {
        base.notes.push(`Reference changed from ${existing.referenceNumber} to ${reference.referenceNumber} (old reference kept for search)`);
    }

    let saved;
    try {
        saved = await saveCandidate(existing, data);
    } catch (error) {
        // Another import created the same Recruitly ID a moment ago: never add a second one.
        if (!existing && error instanceof PortalStrapiError && /unique/i.test(error.message)) {
            return { ...base, outcome: "review", reason: "Saved by another import at the same time; reload and check", possibleMatches: [] };
        }
        throw error;
    }

    if (!existing && allowNew) base.notes.push("Imported as a new candidate: staff confirmed a different person from the similar-named portal candidate");
    return {
        ...base,
        outcome: existing ? "updated" : "created",
        matchedBy: existing ? match.by : "",
        portalDocumentId: saved.documentId,
        portalId: saved.id,
        portalStage: mapped.portalStage,
        ...(undo ? { undo: { portalDocumentId: existing.documentId, portalName: existing.fullName || "", before: undo } } : {}),
    };
}

// One import request (the browser's review-row decisions and undo, or one batch
// of the server-side runner). Imports for the same Recruitly job run one after
// another (see withJobQueue).
export function importPost(session, body) {
    return withJobQueue(`recruitly-job:${String(body?.jobId || "")}`, () =>
        body?.undoLink ? undoAutoLink(session, body) : importRequest(session, body)
    );
}

// "Not the same person" on an automatically linked row: the portal candidate is
// put back as it was (link removed, old reference, details, CV / photo), the
// Recruitly copies of the files attached to it are deleted, and the Recruitly
// candidate is imported as a new candidate (so a later import finds it by
// Recruitly ID and never links the two again).
async function undoAutoLink(session, body) {
    const candidateId = String(body?.undoLink?.candidateId || "");
    const portalDocumentId = String(body?.undoLink?.portalDocumentId || "");
    // The job and client are checked before anything changes: the Recruitly
    // candidate must be imported as new right after the record is put back.
    if (
        !ID_PATTERN.test(candidateId) ||
        !ID_PATTERN.test(portalDocumentId) ||
        !ID_PATTERN.test(String(body?.jobId || "")) ||
        !ID_PATTERN.test(String(body?.clientDocumentId || ""))
    ) {
        return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
    }
    const by = session.user?.email || "staff";

    // Already undone (or linked to someone else since): say so, change nothing.
    try {
        const now = await loadForUndo(portalDocumentId);
        if (!now) return NextResponse.json({ ok: false, error: "The portal candidate no longer exists." }, { status: 404 });
        if (String(now.recruitlyId || "") !== candidateId) {
            return NextResponse.json(
                { ok: false, error: "This portal candidate is no longer linked to that Recruitly record (already undone?). Nothing was changed." },
                { status: 409 }
            );
        }
    } catch (error) {
        console.error("[RECRUITLY_IMPORT] Undo: candidate not read:", error?.message);
        return NextResponse.json({ ok: false, error: "The link could not be undone. Please try again." }, { status: 502 });
    }

    let data;
    let matchRow = null;
    let wasOnJob = true; // unknown (no review row) → never taken off the job
    let recruitlyName = "";
    let filesNotRestored = false;
    try {
        // The record as it was: from the review row saved at the import.
        [matchRow] = await matchRowsFor([portalDocumentId]);
        const auto = importLinkOf(matchRow);
        if (auto) {
            if (String(auto.recruitlyId) !== candidateId || String(auto.autoLink?.jobId || "") !== String(body.jobId)) {
                return NextResponse.json({ ok: false, error: "This link belongs to another job or person. Reload the page." }, { status: 409 });
            }
            data = cleanUndoSnapshot(auto.autoLink?.before);
            if (auto.autoLink?.wasOnJob === false) wasOnJob = false;
            recruitlyName = auto.name || "";
        } else {
            data = cleanUndoSnapshot(body?.undoLink?.before);
        }
    } catch (error) {
        console.error("[RECRUITLY_IMPORT] Undo: review row not read:", error?.message);
        return NextResponse.json({ ok: false, error: "The link could not be undone. Please try again." }, { status: 502 });
    }
    if (!data) return NextResponse.json({ ok: false, error: "Nothing to undo. Reload the page." }, { status: 400 });

    try {
        const current = await loadForUndo(portalDocumentId);
        if (!current) return NextResponse.json({ ok: false, error: "The portal candidate no longer exists." }, { status: 404 });
        if (String(current.recruitlyId || "") !== candidateId) {
            return NextResponse.json(
                { ok: false, error: "This portal candidate is no longer linked to that Recruitly record. Nothing was changed." },
                { status: 409 }
            );
        }

        try {
            await strapiRequest(`/candidates/${encodeURIComponent(portalDocumentId)}`, {
                method: "PUT",
                query: { status: "published" },
                body: { data },
            });
        } catch (error) {
            // e.g. the old CV was deleted meanwhile: put the details back without the files.
            if (!(error instanceof PortalStrapiError)) throw error;
            const withoutFiles = { ...data };
            for (const k of UNDO_FILES) delete withoutFiles[k];
            await strapiRequest(`/candidates/${encodeURIComponent(portalDocumentId)}`, {
                method: "PUT",
                query: { status: "published" },
                body: { data: withoutFiles },
            });
            for (const k of UNDO_FILES) delete data[k];
            filesNotRestored = true;
        }
        for (const k of UNDO_FILES) {
            const file = current[k];
            if (!filesNotRestored && file?.id && file.id !== data[k] && String(file.caption || "").startsWith(RECRUITLY_FILE_TAG)) {
                await strapiDeleteFile(file.id).catch(() => {});
            }
        }
        // Match Candidates screen: the row is open again (no suggestion), with a note.
        const wasAutomatic = Boolean(autoLinkOf(matchRow));
        const linkedByImport =
            matchRow?.status === MATCH_STATUS.CONFIRMED &&
            (importLinkOf(matchRow) || matchRow.note === "Linked by a Recruitly import" || String(matchRow.note || "").startsWith(AUTO_LINK_NOTE));
        if (linkedByImport) {
            try {
                await updateMatchRow(matchRow.documentId, {
                    status: MATCH_STATUS.NONE,
                    suggestions: [],
                    linkedRecruitlyId: null,
                    linkedCaNumber: null,
                    decidedBy: by,
                    decidedAt: new Date().toISOString(),
                    note: wasAutomatic ? "Automatic link undone (not the same person)" : "Link undone (not the same person)",
                });
            } catch (error) {
                console.error("[RECRUITLY_IMPORT] Undo: match row not reopened:", error?.message);
            }
        }
        console.log(`[RECRUITLY_IMPORT] ${by} undid link of ${candidateId} to ${portalDocumentId}`);
    } catch (error) {
        console.error("[RECRUITLY_IMPORT] Undo failed:", error?.message);
        return NextResponse.json({ ok: false, error: "The link could not be undone. Please try again." }, { status: 502 });
    }

    const internal = { removeFromJob: wasOnJob ? [] : [portalDocumentId] };
    const res = await importRequest(
        session,
        { jobId: body.jobId, clientDocumentId: body.clientDocumentId, candidateIds: [candidateId], newCandidateIds: [candidateId], freshPipeline: false },
        internal
    );
    const json = await res.json();
    const notes = ["Link undone: the portal candidate is back as it was"];
    if (filesNotRestored) notes.push("Their old CV / photo could not be put back (the file no longer exists); the rest was");
    if (internal.keptOnJob) notes.push("They stay on this job because it now has an offer letter or chats for them");
    // The link is undone even if the Recruitly candidate could not be added as
    // new this time: say so plainly instead of returning an error.
    if (!res.ok || !json.ok) {
        return NextResponse.json({
            ok: true,
            results: [
                {
                    candidateId,
                    name: recruitlyName,
                    outcome: "skipped",
                    reason: `${notes[0]}, but the Recruitly candidate could not be added as a new candidate this time (${json.error || "error"}). Import them again and choose “Import as new candidate”.`,
                    notes: notes.slice(1),
                },
            ],
        });
    }
    for (const r of json.results || []) {
        if (r.candidateId === candidateId) r.notes = [...notes, ...(r.notes || [])];
    }
    return NextResponse.json(json, { status: res.status });
}

// internal.removeFromJob (undo only, never from the browser): portal candidates
// to take off the job because the undone link had added them to it.
async function importRequest(session, body, internal = {}) {
    const jobId = String(body?.jobId || "");
    const clientDocumentId = String(body?.clientDocumentId || "");
    const candidateIds = Array.isArray(body?.candidateIds) ? [...new Set(body.candidateIds.map(String))] : [];
    // First request of an import re-reads the pipeline from Recruitly; the rest reuse it.
    const freshPipeline = body?.freshPipeline !== false;
    // Candidates staff confirmed as different people from a similar-named portal
    // candidate (review list → "Import as new candidate"). Must be in candidateIds.
    const newCandidateIds = new Set(
        (Array.isArray(body?.newCandidateIds) ? body.newCandidateIds : []).map(String).filter((id) => candidateIds.includes(id))
    );
    // Review list → "Same person – link": { <Recruitly candidate ID>: <portal candidate documentId> }.
    const linkTo = Object.fromEntries(
        Object.entries(body?.linkTo && typeof body.linkTo === "object" ? body.linkTo : {})
            .map(([k, v]) => [String(k), String(v || "")])
            .filter(([k, v]) => candidateIds.includes(k) && ID_PATTERN.test(v))
    );

    if (!ID_PATTERN.test(jobId)) {
        return NextResponse.json({ ok: false, error: "Invalid Recruitly job." }, { status: 400 });
    }
    if (!ID_PATTERN.test(clientDocumentId)) {
        return NextResponse.json({ ok: false, error: "Invalid portal client." }, { status: 400 });
    }
    if (candidateIds.length === 0 || candidateIds.length > MAX_PER_IMPORT || !candidateIds.every((id) => ID_PATTERN.test(id))) {
        return NextResponse.json(
            { ok: false, error: `Choose between 1 and ${MAX_PER_IMPORT} candidates.` },
            { status: 400 }
        );
    }

    const counter = createCallCounter();
    const results = [];
    let portalJob = null;
    let jobCreated = false;
    let pipelineChange = null;

    try {
        // 0. The job must belong to the client's linked Recruitly company.
        const client = await loadClient(clientDocumentId);
        if (!client) throw new JobImportError("Portal client not found.", 404);
        if (!client.recruitlyCompanyId) throw new JobImportError("This client is not linked to a Recruitly company.", 400);

        // The job comes from the cached job list (0 calls when warm). The full job
        // record is read only if it is missing there, or to create the portal job
        // (the list has no short description).
        let fullJob = null;
        const loadFullJob = async () => {
            if (!fullJob) {
                const json = await getJob(jobId, { counter });
                fullJob = json?.data && !Array.isArray(json.data) ? json.data : json;
            }
            return fullJob;
        };
        const jobList = await listJobsCached({ counter });
        let recruitlyJob = (Array.isArray(jobList?.data) ? jobList.data : []).find((j) => String(j?.id) === jobId);
        if (!recruitlyJob) recruitlyJob = await loadFullJob();
        if (!recruitlyJob?.id) throw new JobImportError("Recruitly job not found.", 404);
        if (recruitlyJob.companyId !== client.recruitlyCompanyId) {
            throw new JobImportError("This Recruitly job belongs to a different company than the client's link.", 400);
        }

        // Portal job: the one linked to this Recruitly job (step 4 on the screen,
        // POST /api/recruitly/jobs/<id>/portal-job/). Not linked yet: created only
        // when the client has no unlinked portal job to choose from; else refused.
        ({ job: portalJob, created: jobCreated } = await findOrCreatePortalJob(recruitlyJob, client, {
            loadFullJob,
            createIfClientHasNone: true,
        }));

        // Re-check every candidate against the live pipeline and stage mapping.
        const { entries, complete } = await jobPipelineForImport(jobId, { counter, fresh: freshPipeline });
        const active = entries.filter((e) => e?.rejected !== true);
        const placementList = await placementsForJob(active, jobId, { counter });
        const stageLookup = await loadStageLookup({ counter });
        const roleCache = new Map();
        const loadPortalNames = portalNameList();
        const sameJob = {
            jobCandidates: (portalJob.assignCandidatesToJob || []).map((item) => item?.candidate).filter((c) => c?.documentId),
            entries,
            jobRef: portalJob.referenceNo || recruitlyJob.reference || "this job",
        };

        // 1. Decide per candidate from the live pipeline and stage mapping.
        const eligible = [];
        for (const candidateId of candidateIds) {
            const entry = active.find((e) => String(e?.candidateId) === candidateId);
            if (!entry) {
                results.push({ candidateId, outcome: "skipped", reason: "Not on this job's pipeline (or rejected)", notes: [] });
                continue;
            }

            const placementStatus = placementList
                ? placementStatusFor(placementList.placements, entry.candidateId, entry.jobId || jobId)
                : null;
            const mapped = mapPipelineEntry(entry, { placementStatus, stageLookup });
            if (mapped.action !== ACTION.SHOW) {
                results.push({
                    candidateId,
                    name: entry.candidateName || "",
                    outcome: "skipped",
                    reason: mapped.reason || "Not shown to clients at this stage",
                    notes: [],
                });
                continue;
            }
            eligible.push({ candidateId, entry, mapped });
        }

        // 2. Read the Recruitly profiles, 3 at a time (Recruitly is slow per call),
        //    with each candidate's file list (R2) at the same time. A review-row
        //    decision (link / import as new / undo) reuses what the import read
        //    in the last hour: no Recruitly call (see recentProfiles).
        const profiles = await mapLimit(eligible, 3, async (item) => {
            const reuse = linkTo[item.candidateId] || newCandidateIds.has(item.candidateId) ? recentProfile(item.candidateId) : null;
            if (reuse) return reuse;
            const [profileRead, filesRead] = await Promise.allSettled([
                getCandidate(item.candidateId, { counter }),
                listCandidateFiles(item.candidateId, { counter }),
            ]);
            if (profileRead.status === "rejected") return { error: profileRead.reason };
            const read = { profile: profileRead.value, files: filesRead.status === "fulfilled" ? filesRead.value : null };
            if (read.profile && read.files) rememberProfile(item.candidateId, read);
            return read;
        });
        const filesByCandidate = new Map(eligible.map((item, i) => [item.candidateId, profiles[i]?.files ?? null]));

        // 3. Save in the portal one by one, so two rows can never race into a duplicate.
        for (const [i, item] of eligible.entries()) {
            const { profile, error: readError } = profiles[i];
            if (readError) {
                console.error("[RECRUITLY_IMPORT] Read failed:", item.candidateId, readError?.message);
                results.push({ candidateId: item.candidateId, name: item.entry.candidateName || "", outcome: "failed", reason: "Recruitly request failed", notes: [] });
                continue;
            }
            try {
                results.push(
                    await importOne({
                        ...item,
                        profile,
                        roleCache,
                        counter,
                        loadPortalNames,
                        allowNew: newCandidateIds.has(item.candidateId),
                        linkTo: linkTo[item.candidateId] || "",
                        sameJob,
                    })
                );
            } catch (error) {
                console.error("[RECRUITLY_IMPORT] Candidate failed:", item.candidateId, error?.message);
                results.push({
                    candidateId: item.candidateId,
                    name: item.entry.candidateName || "",
                    outcome: "failed",
                    reason: error instanceof RecruitlyError ? "Recruitly request failed" : "Could not save in the portal",
                    notes: [],
                });
            }
        }

        // 3. (end) Automatic and staff-chosen links → kept on the Match Candidates
        //    screen with the record as it was, so they can be undone after this
        //    window is closed.
        for (const r of results) {
            if (!r.undo || r.outcome !== "updated") continue;
            try {
                await recordAutoLink({
                    kind: r.autoLinked ? "auto" : "staff",
                    wasOnJob: r.autoLinked || sameJob.jobCandidates.some((c) => c.documentId === r.portalDocumentId),
                    candidateDocumentId: r.portalDocumentId,
                    recruitlyId: r.candidateId,
                    caNumber: r.reference,
                    recruitlyName: r.name,
                    jobRef: sameJob.jobRef,
                    jobId,
                    clientDocumentId,
                    before: r.undo.before,
                    by: session.user?.email || "staff",
                });
            } catch (error) {
                console.error("[RECRUITLY_IMPORT] Link not recorded for undo:", r.candidateId, error?.message);
                r.notes.push("Not listed on the Match Candidates screen (could not be saved); undo it here if needed.");
            }
        }

        // 3a. Review rows: the portal jobs each possible match is on, to compare.
        const reviewRows = results.filter((r) => r.outcome === "review" && r.possibleMatches?.length);
        if (reviewRows.length) {
            try {
                const jobsById = await jobsOfCandidates(reviewRows.flatMap((r) => r.possibleMatches.map((m) => m.documentId)));
                for (const r of reviewRows) for (const m of r.possibleMatches) m.jobs = jobsById.get(m.documentId) || [];
            } catch (error) {
                console.error("[RECRUITLY_IMPORT] Review jobs failed:", error?.message);
            }
        }

        // 3b. R2 / R3: latest Full Candidate Profile and Photo into portal storage,
        //     3 candidates at a time. A file problem never undoes the candidate
        //     import; it is reported instead.
        const saved = results.filter((r) => (r.outcome === "created" || r.outcome === "updated") && r.portalDocumentId);
        await mapLimit(saved, 3, async (r) => {
            try {
                const synced = await syncCandidateFiles({
                    recruitlyCandidateId: r.candidateId,
                    portalDocumentId: r.portalDocumentId,
                    files: filesByCandidate.get(r.candidateId) ?? undefined,
                    counter,
                });
                r.files = { cv: synced.cv, photo: synced.photo };
                r.notes.push(...synced.notes);
            } catch (error) {
                console.error("[RECRUITLY_IMPORT] Files failed:", r.candidateId, error?.message);
                r.files = { cv: "failed", photo: "failed" };
                r.notes.push("Files could not be copied from Recruitly this time; the candidate was still imported");
            }
        });

        // 4. Pipeline on the portal job: add / update stage, remove rejected or ended.
        const upserts = results
            .filter((r) => (r.outcome === "created" || r.outcome === "updated") && r.portalDocumentId)
            .map((r) => ({ candidateDocumentId: r.portalDocumentId, stage: r.portalStage }));

        const removeReasons = new Map();
        for (const e of entries) {
            if (e?.rejected === true) {
                removeReasons.set(String(e.candidateId), "Rejected in Recruitly");
                continue;
            }
            const placementStatus = placementList
                ? placementStatusFor(placementList.placements, e.candidateId, e.jobId || jobId)
                : null;
            const m = mapPipelineEntry(e, { placementStatus, stageLookup });
            if (m.action === ACTION.REMOVE) removeReasons.set(String(e.candidateId), m.reason || "Removed in Recruitly");
        }
        const previousPipelineIds = Array.isArray(portalJob.recruitlyPipelineIds) ? portalJob.recruitlyPipelineIds : [];
        for (const id of goneFromPipeline(previousPipelineIds, entries, complete)) {
            if (!removeReasons.has(id)) removeReasons.set(id, "No longer on the Recruitly job");
        }
        const upsertDocIds = new Set(upserts.map((u) => u.candidateDocumentId));
        const docIdByRecruitly = await documentIdsForRecruitlyIds([...removeReasons.keys()]);
        const removeDocIds = new Set();
        const reasonByDocId = new Map();
        for (const [recruitlyId, docId] of docIdByRecruitly) {
            if (upsertDocIds.has(docId)) continue;
            removeDocIds.add(docId);
            reasonByDocId.set(docId, removeReasons.get(String(recruitlyId)));
        }
        // Undo: the link had added this portal candidate to the job; take them off
        // again, unless the job now holds an offer letter or chats for them.
        for (const docId of internal.removeFromJob || []) {
            const item = (portalJob.assignCandidatesToJob || []).find((it) => it?.candidate?.documentId === docId);
            if (!item || upsertDocIds.has(docId)) continue;
            const chats = item.pipline_chats?.data ?? item.pipline_chats ?? [];
            if (item.offerLetter?.id || item.offerLetter?.data || (Array.isArray(chats) && chats.length)) {
                internal.keptOnJob = true;
                continue;
            }
            removeDocIds.add(docId);
            reasonByDocId.set(docId, "the undone link had added them; they were not on this job before");
        }

        pipelineChange = mergePipeline(portalJob.assignCandidatesToJob || [], upserts, removeDocIds);
        const pipelineChanged = pipelineChange.added.length || pipelineChange.changed.length || pipelineChange.removed.length;
        const nextPipelineIds = complete ? pipelineCandidateIds(entries) : null;
        const idsChanged = nextPipelineIds !== null && nextPipelineIds.length > 0 && !sameIds(nextPipelineIds, previousPipelineIds);
        if (pipelineChanged || idsChanged) {
            await saveJobFields(portalJob.documentId, {
                ...(pipelineChanged ? { assignCandidatesToJob: pipelineChange.items } : {}),
                ...(idsChanged ? { recruitlyPipelineIds: nextPipelineIds } : {}),
            });
        }

        const jobRef = portalJob.referenceNo || recruitlyJob.reference || "the job";
        const label = (stage) => STAGE_LABEL[stage] || stage || "—";
        for (const r of results) {
            if (!r.portalDocumentId) continue;
            const change = pipelineChange.changed.find((c) => c.documentId === r.portalDocumentId);
            if (pipelineChange.added.includes(r.portalDocumentId)) r.stageNote = `Added to ${jobRef} as ${label(r.portalStage)}`;
            else if (change) r.stageNote = `Stage on ${jobRef}: ${label(change.from)} → ${label(change.to)}`;
            else r.stageNote = `Already on ${jobRef} as ${label(r.portalStage)}`;
        }
        for (const gone of pipelineChange.removed) {
            results.push({
                candidateId: gone.documentId,
                name: gone.fullName,
                reference: gone.reference,
                outcome: "removed",
                reason: `Taken off ${jobRef}: ${reasonByDocId.get(gone.documentId) || "no longer shown"}. Record and files kept.`,
                notes: [],
            });
        }
    } catch (error) {
        if (error instanceof JobImportError) {
            return NextResponse.json({ ok: false, error: error.message, results, recruitlyCalls: counter.calls }, { status: error.status });
        }
        const message =
            error instanceof RecruitlyError
                ? friendlyRecruitlyMessage(error)
                : error instanceof PortalStrapiError
                  ? `Import failed: the portal refused the change (${error.message}).`
                  : "Import failed.";
        console.error("[RECRUITLY_IMPORT] Import failed:", error?.stack || error?.message);
        return NextResponse.json({ ok: false, error: message, results, recruitlyCalls: counter.calls }, { status: 502 });
    }

    const count = (outcome) => results.filter((r) => r.outcome === outcome).length;
    const summary = {
        created: count("created"),
        updated: count("updated"),
        review: count("review"),
        skipped: count("skipped"),
        failed: count("failed"),
        removed: count("removed"),
        autoLinked: results.filter((r) => r.autoLinked).length,
    };

    console.log(
        `[RECRUITLY_IMPORT] ${session.user?.email || "staff"} job ${jobId}: created ${summary.created}, updated ${summary.updated} (auto-linked ${summary.autoLinked}), review ${summary.review}, skipped ${summary.skipped}, failed ${summary.failed}, removed ${summary.removed}, portal job ${portalJob?.referenceNo || "-"}${jobCreated ? " (created)" : ""}, Recruitly calls ${counter.calls}`
    );

    const publicResults = results.map(({ portalId: _internal, ...rest }) => rest);
    return NextResponse.json({
        ok: true,
        jobId,
        job: portalJob
            ? { documentId: portalJob.documentId, referenceNo: portalJob.referenceNo || "", title: portalJob.title || "", created: jobCreated }
            : null,
        summary,
        results: publicResults,
        recruitlyCalls: counter.calls,
    });
}
