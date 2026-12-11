// Server-side Recruitly import runs (10 Dec 2026).
//
// Staff start an import on the import screen; the run is saved in Strapi
// (Recruitly Import Run) and this server works through the candidates by
// itself, IMPORT_BATCH at a time, through the same import logic as before
// (importPost: matching, files, stages, links, one request per job at a time).
// The browser only shows progress, so closing the tab or the laptop going to
// sleep does not stop it. After every batch the position and results are
// saved; if the portal restarts, the run carries on from there (see
// instrumentation.js).
//
// Runs are worked through one after another (Recruitly's limit is shared by
// all of them anyway). Stop: the row is marked "stopped"; the runner checks
// the row before each batch.
import { strapiFetchAll, strapiRequest } from "@/lib/server/portalStrapi";
import { importPost } from "@/lib/server/recruitlyImport";

const RUNS = "/recruitly-import-runs";
export const IMPORT_BATCH = 5;
export const MAX_PER_RUN = 2000;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const ACTIVE = ["queued", "running"];

// A failed batch (Recruitly or the portal not answering) is tried again after
// a pause; after BATCH_TRIES failures in a row the run stops as "failed" and
// staff can start it again (already imported candidates are just updated).
const BATCH_TRIES = 4;
const RETRY_WAIT_MS = Number(process.env.IMPORT_RUN_RETRY_WAIT_MS) || 30000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One runner loop per server process (Next bundles routes separately).
const state = (globalThis.__recruitlyImportRunner ??= { loop: null, again: false });

export class ImportRunError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.name = "ImportRunError";
        this.status = status;
    }
}

function resultKey(r) {
    return `${r?.outcome === "removed" ? "removed:" : ""}${r?.candidateId}`;
}

// Candidates worth one more try at the end of a run: the Recruitly profile
// could not be read ("failed"), or the CV / photo could not be copied (a passing
// Recruitly hiccup). "removed" rows carry a portal id, never retried.
export function retryIdsFrom(items) {
    return (Array.isArray(items) ? items : [])
        .filter(
            (r) =>
                r?.candidateId &&
                r.outcome !== "removed" &&
                (r.outcome === "failed" || r.files?.cv === "failed" || r.files?.photo === "failed")
        )
        .map((r) => String(r.candidateId));
}

// What the screen gets: progress, results so far, estimated time left.
export function publicRun(row) {
    if (!row) return null;
    const total = Array.isArray(row.candidateIds) ? row.candidateIds.length : 0;
    const position = Math.min(Number(row.position) || 0, total);
    const results = row.results && typeof row.results === "object" ? row.results : {};
    let etaSeconds = null;
    if (ACTIVE.includes(row.state) && position > 0 && row.startedAt) {
        const elapsed = (Date.now() - new Date(row.startedAt).getTime()) / 1000;
        if (elapsed > 0) etaSeconds = Math.round((elapsed / position) * (total - position));
    }
    return {
        id: row.documentId,
        jobId: row.recruitlyJobId,
        clientDocumentId: row.clientDocumentId,
        state: row.state,
        total,
        position,
        job: results.job || null,
        results: Array.isArray(results.items) ? results.items : [],
        recruitlyCalls: Number(row.recruitlyCalls) || 0,
        startedBy: row.startedBy || "",
        startedAt: row.startedAt || null,
        finishedAt: row.finishedAt || null,
        lastError: row.lastError || "",
        etaSeconds,
        // Stopped or failed part way: the rest, so staff can carry on with them.
        remainingIds: ["stopped", "failed"].includes(row.state) && Array.isArray(row.candidateIds) ? row.candidateIds.slice(position) : [],
        // Stopped: true once the runner has finished the batch under way (the
        // count no longer changes). Also true if it never started (stopped while
        // queued) or after 2 minutes (e.g. the portal restarted meanwhile).
        settled:
            row.state !== "stopped" ||
            !row.heartbeatAt ||
            !row.finishedAt ||
            new Date(row.heartbeatAt) > new Date(row.finishedAt) ||
            Date.now() - new Date(row.finishedAt).getTime() > 120000,
        // Finished, but some still failed after the automatic retry: "Retry the N failed".
        failedIds: row.state === "done" ? retryIdsFrom(results.items) : [],
    };
}

async function loadRun(documentId) {
    const json = await strapiRequest(`${RUNS}/${encodeURIComponent(documentId)}`);
    return json?.data || null;
}

async function saveRun(documentId, data) {
    const json = await strapiRequest(`${RUNS}/${encodeURIComponent(documentId)}`, { method: "PUT", body: { data } });
    return json?.data || null;
}

async function activeRuns(filters = {}) {
    return strapiFetchAll(RUNS, { filters: { state: { $in: ACTIVE }, ...filters }, sort: ["createdAt:asc"] });
}

// Latest run for a Recruitly job (running, or the last one finished).
export async function latestRunForJob(jobId) {
    if (!ID_PATTERN.test(String(jobId || ""))) throw new ImportRunError("Invalid Recruitly job.");
    const json = await strapiRequest(RUNS, {
        query: { filters: { recruitlyJobId: { $eq: jobId } }, sort: ["createdAt:desc"], pagination: { page: 1, pageSize: 1 } },
    });
    return Array.isArray(json?.data) ? json.data[0] || null : null;
}

// Review rows of a job for the "Needs review" status on the import screen: the
// last few runs (a "Carry on" run holds only the rest), oldest first, so each
// candidate's latest outcome wins. Only rows whose latest outcome is "review".
export const REVIEW_RUNS = 10;
export function reviewsFromRuns(runsNewestFirst) {
    const latest = new Map();
    for (const row of [...(runsNewestFirst || [])].reverse()) {
        for (const r of Array.isArray(row?.results?.items) ? row.results.items : []) {
            if (r?.candidateId && r.outcome !== "removed") latest.set(String(r.candidateId), r);
        }
    }
    return [...latest.values()].filter((r) => r.outcome === "review");
}

export async function reviewsForJob(jobId) {
    if (!ID_PATTERN.test(String(jobId || ""))) throw new ImportRunError("Invalid Recruitly job.");
    const json = await strapiRequest(RUNS, {
        query: {
            filters: { recruitlyJobId: { $eq: jobId } },
            fields: ["results", "createdAt"],
            sort: ["createdAt:desc"],
            pagination: { page: 1, pageSize: REVIEW_RUNS },
        },
    });
    return reviewsFromRuns(Array.isArray(json?.data) ? json.data : []);
}

// Runs still going, for the banner on the import screen.
export async function runningRuns() {
    return activeRuns();
}

export async function startRun({ session, jobId, clientDocumentId, candidateIds }) {
    jobId = String(jobId || "");
    clientDocumentId = String(clientDocumentId || "");
    const ids = [...new Set((Array.isArray(candidateIds) ? candidateIds : []).map(String))];
    if (!ID_PATTERN.test(jobId)) throw new ImportRunError("Invalid Recruitly job.");
    if (!ID_PATTERN.test(clientDocumentId)) throw new ImportRunError("Invalid portal client.");
    if (ids.length === 0 || ids.length > MAX_PER_RUN || !ids.every((id) => ID_PATTERN.test(id))) {
        throw new ImportRunError(`Choose between 1 and ${MAX_PER_RUN} candidates.`);
    }

    // One import at a time per Recruitly job (the browser's click and the row
    // creation are queued per job, so two clicks can't both pass this check).
    const queueKey = `import-run-start:${jobId}`;
    const previous = state[queueKey] || Promise.resolve();
    const create = previous.then(async () => {
        const [running] = await activeRuns({ recruitlyJobId: { $eq: jobId } });
        if (running) {
            throw new ImportRunError(
                `An import for this job is already running (started by ${running.startedBy || "staff"}). It carries on by itself; wait for it to finish or stop it first.`,
                409
            );
        }
        const json = await strapiRequest(RUNS, {
            method: "POST",
            body: {
                data: {
                    recruitlyJobId: jobId,
                    clientDocumentId,
                    candidateIds: ids,
                    position: 0,
                    state: "queued",
                    results: { job: null, items: [] },
                    recruitlyCalls: 0,
                    startedBy: session?.user?.email || "staff",
                    startedAt: new Date().toISOString(),
                },
            },
        });
        return json?.data;
    });
    state[queueKey] = create.catch(() => {});
    const row = await create;
    console.log(`[IMPORT_RUN] ${row.startedBy} started run ${row.documentId} for job ${jobId}: ${ids.length} candidates`);
    kickRunner();
    return row;
}

export async function stopRun(documentId, session) {
    const row = await loadRun(documentId);
    if (!row) throw new ImportRunError("Import not found.", 404);
    if (!ACTIVE.includes(row.state)) return row;
    const saved = await saveRun(documentId, {
        state: "stopped",
        finishedAt: new Date().toISOString(),
        lastError: `Stopped by ${session?.user?.email || "staff"}`,
    });
    console.log(`[IMPORT_RUN] ${session?.user?.email || "staff"} stopped run ${documentId} at ${row.position}`);
    return saved;
}

// Starts the loop if it is not running; if it is, makes it look again when done.
export function kickRunner() {
    if (state.loop) {
        state.again = true;
        return;
    }
    state.loop = (async () => {
        try {
            do {
                state.again = false;
                for (;;) {
                    const [next] = await activeRuns();
                    if (!next) break;
                    await workThrough(next);
                }
            } while (state.again);
        } catch (error) {
            console.error("[IMPORT_RUN] Runner stopped:", error?.message);
        } finally {
            state.loop = null;
        }
    })();
}

async function workThrough(row) {
    const id = row.documentId;
    const ids = Array.isArray(row.candidateIds) ? row.candidateIds.map(String) : [];
    const results = new Map((row.results?.items || []).map((r) => [resultKey(r), r]));
    let job = row.results?.job || null;
    let position = Math.min(Number(row.position) || 0, ids.length);
    let calls = Number(row.recruitlyCalls) || 0;
    const session = { ok: true, user: { email: row.startedBy || "staff" } };

    // One batch through the import logic, tried up to BATCH_TRIES times.
    async function tryBatch(part, freshPipeline) {
        let lastError = "";
        let failedCalls = 0;
        for (let attempt = 1; attempt <= BATCH_TRIES; attempt += 1) {
            try {
                const res = await importPost(session, {
                    jobId: row.recruitlyJobId,
                    clientDocumentId: row.clientDocumentId,
                    candidateIds: part,
                    // First batch re-reads the pipeline from Recruitly; the rest reuse it (60 s).
                    freshPipeline,
                });
                const body = await res.json();
                if (res.ok && body?.ok) return { json: body, lastError: "", failedCalls };
                lastError = body?.error || `Import returned ${res.status}`;
                failedCalls += Number(body?.recruitlyCalls) || 0;
                // Problems with the request itself (wrong job / client) will not get better.
                if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
            } catch (error) {
                lastError = error?.message || "Import failed";
            }
            console.warn(`[IMPORT_RUN] run ${id}: batch of ${part.length} failed (try ${attempt}): ${lastError}`);
            if (attempt < BATCH_TRIES) await sleep(RETRY_WAIT_MS);
        }
        return { json: null, lastError, failedCalls };
    }

    if (row.state === "queued" || position > 0) {
        console.log(`[IMPORT_RUN] run ${id} job ${row.recruitlyJobId}: ${position > 0 ? `carrying on at ${position}` : "starting"} of ${ids.length}`);
    }
    await saveRun(id, { state: "running", heartbeatAt: new Date().toISOString() });

    while (position < ids.length) {
        // Stopped by staff (or removed) since the last batch?
        const current = await loadRun(id);
        if (!current || current.state !== "running") {
            console.log(`[IMPORT_RUN] run ${id}: ${current?.state || "removed"} at ${position} of ${ids.length}`);
            // Stopped: the batch under way has finished; the screen waits for this
            // to show the final count (publicRun().settled).
            if (current) await saveRun(id, { heartbeatAt: new Date().toISOString() });
            return;
        }

        const part = ids.slice(position, position + IMPORT_BATCH);
        const { json, lastError, failedCalls } = await tryBatch(part, position === 0);
        calls += failedCalls;

        if (!json) {
            await saveRun(id, {
                state: "failed",
                finishedAt: new Date().toISOString(),
                lastError,
                recruitlyCalls: calls,
                heartbeatAt: new Date().toISOString(),
            });
            console.error(`[IMPORT_RUN] run ${id}: failed at ${position} of ${ids.length}: ${lastError}`);
            return;
        }

        if (json.job) job = job ? { ...json.job, created: job.created || json.job.created } : json.job;
        for (const r of json.results || []) results.set(resultKey(r), r);
        calls += Number(json.recruitlyCalls) || 0;
        position += part.length;

        await saveRun(id, {
            position,
            results: { job, items: [...results.values()] },
            recruitlyCalls: calls,
            portalJobRef: job?.referenceNo || null,
            heartbeatAt: new Date().toISOString(),
        });
    }

    // End of the list: one more try for candidates that failed or whose files
    // could not be copied, after a pause (Recruitly hiccups pass). Done once per
    // run; after a restart in the middle of it, it simply runs again.
    if (!row.results?.retried) {
        const again = retryIdsFrom([...results.values()]);
        if (again.length) {
            console.log(`[IMPORT_RUN] run ${id}: trying ${again.length} failed candidate(s) again`);
            await sleep(RETRY_WAIT_MS);
            for (let i = 0; i < again.length; i += IMPORT_BATCH) {
                const current = await loadRun(id);
                if (!current || current.state !== "running") {
                    console.log(`[IMPORT_RUN] run ${id}: ${current?.state || "removed"} during the retry`);
                    return;
                }
                const { json, lastError, failedCalls } = await tryBatch(again.slice(i, i + IMPORT_BATCH), false);
                calls += failedCalls;
                if (!json) {
                    // Leave them as failed; staff see "Retry the N failed".
                    console.warn(`[IMPORT_RUN] run ${id}: retry stopped: ${lastError}`);
                    break;
                }
                for (const r of json.results || []) results.set(resultKey(r), r);
                calls += Number(json.recruitlyCalls) || 0;
                await saveRun(id, {
                    results: { job, items: [...results.values()] },
                    recruitlyCalls: calls,
                    heartbeatAt: new Date().toISOString(),
                });
            }
        }
    }

    await saveRun(id, {
        state: "done",
        finishedAt: new Date().toISOString(),
        results: { job, items: [...results.values()], retried: true },
        recruitlyCalls: calls,
        heartbeatAt: new Date().toISOString(),
    });

    const count = (o) => [...results.values()].filter((r) => r.outcome === o).length;
    console.log(
        `[IMPORT_RUN] run ${id} job ${row.recruitlyJobId} done: ${ids.length} candidates, created ${count("created")}, updated ${count("updated")}, review ${count("review")}, skipped ${count("skipped")}, failed ${count("failed")}, removed ${count("removed")}, Recruitly calls ${calls}`
    );
}
