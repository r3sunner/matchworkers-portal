// POST /api/recruitly/import/ – staff only (server-checked session).
// Review-row decisions (link / import as new), undo of a link, and small
// imports. The import of a whole job runs on the server instead
// (POST /api/recruitly/import-runs/). The logic is in lib/server/recruitlyImport.js.
import { NextResponse } from "next/server";
import { verifyStaffSession } from "@/lib/server/requireStaffSession";
import { importPost } from "@/lib/server/recruitlyImport";

export const runtime = "nodejs";

export async function POST(req) {
    const session = await verifyStaffSession();
    if (!session.ok) {
        return NextResponse.json({ ok: false, error: session.error }, { status: session.status });
    }

    const body = await req.json().catch(() => null);
    return importPost(session, body);
}
