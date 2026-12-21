// Server-side Recruitly import runs – staff only (server-checked session).
// POST { jobId, clientDocumentId, candidateIds } → starts a run; the server
//   works through it by itself (lib/server/importRunner.js).
// GET ?jobId=<Recruitly job id> → the latest run for that job (progress and
//   results; while it runs, othersActive = number of other imports going);
//   &reviews=1 adds the job's open review rows (last runs);
//   without jobId → the runs still going.
import { NextResponse } from "next/server";
import { verifyStaffSession } from "@/lib/server/requireStaffSession";
import { ImportRunError, latestRunForJob, publicRun, reviewsForJob, runningRuns, startRun } from "@/lib/server/importRunner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorResponse(error, fallback) {
    if (error instanceof ImportRunError) {
        return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
    }
    console.error("[IMPORT_RUN]", fallback, error?.message);
    return NextResponse.json({ ok: false, error: fallback }, { status: 502 });
}

export async function POST(req) {
    const session = await verifyStaffSession();
    if (!session.ok) return NextResponse.json({ ok: false, error: session.error }, { status: session.status });

    const body = await req.json().catch(() => null);
    try {
        const row = await startRun({
            session,
            jobId: body?.jobId,
            clientDocumentId: body?.clientDocumentId,
            candidateIds: body?.candidateIds,
        });
        return NextResponse.json({ ok: true, run: publicRun(row) });
    } catch (error) {
        return errorResponse(error, "The import could not be started. Please try again.");
    }
}

export async function GET(req) {
    const session = await verifyStaffSession();
    if (!session.ok) return NextResponse.json({ ok: false, error: session.error }, { status: session.status });

    const jobId = new URL(req.url).searchParams.get("jobId");
    try {
        if (jobId) {
            const withReviews = new URL(req.url).searchParams.get("reviews") === "1";
            const [row, reviews] = await Promise.all([latestRunForJob(jobId), withReviews ? reviewsForJob(jobId) : null]);
            const run = publicRun(row);
            // Active: how many other imports are going too (a count only – no
            // names or jobs of other staff), for the "taking turns" message.
            if (run && ["queued", "running"].includes(run.state)) {
                run.othersActive = (await runningRuns()).filter((r) => r.documentId !== run.id).length;
            }
            return NextResponse.json({ ok: true, run, ...(reviews ? { reviews } : {}) });
        }
        const runs = await runningRuns();
        return NextResponse.json({
            ok: true,
            runs: runs.map((r) => {
                const { results: _r, ...rest } = publicRun(r);
                return rest;
            }),
        });
    } catch (error) {
        return errorResponse(error, "The import progress could not be read. Please try again.");
    }
}
