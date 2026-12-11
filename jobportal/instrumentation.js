// Runs once when the portal server starts (Next.js instrumentation hook).
// Picks up server-side Recruitly imports that were still going when the portal
// stopped (a release or a restart) and carries on from where they were. Also
// looks again every few minutes, in case the runner stopped on an error (for
// example Strapi not answering for a while).
export async function register() {
    if (process.env.NEXT_RUNTIME !== "nodejs") return;
    const { kickRunner } = await import("./lib/server/importRunner");
    setTimeout(kickRunner, 15000);
    setInterval(kickRunner, 5 * 60 * 1000).unref?.();
}
