// POST /api/recruitly/import-runs/<id>/stop/ – staff only. Stops a server-side
// import before its next batch; candidates already imported stay imported.
import { NextResponse } from "next/server";
import { verifyStaffSession } from "@/lib/server/requireStaffSession";
import { ImportRunError, publicRun, stopRun } from "@/lib/server/importRunner";

export const runtime = "nodejs";

const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

export async function POST(_req, { params }) {
    const session = await verifyStaffSession();
    if (!session.ok) return NextResponse.json({ ok: false, error: session.error }, { status: session.status });

    const { runId } = await params;
    if (!ID_PATTERN.test(String(runId || ""))) {
        return NextResponse.json({ ok: false, error: "Invalid import." }, { status: 400 });
    }
    try {
        return NextResponse.json({ ok: true, run: publicRun(await stopRun(runId, session)) });
    } catch (error) {
        if (error instanceof ImportRunError) {
            return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
        }
        console.error("[IMPORT_RUN] Stop failed:", error?.message);
        return NextResponse.json({ ok: false, error: "The import could not be stopped. Please try again." }, { status: 502 });
    }
}
