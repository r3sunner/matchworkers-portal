// Test-only stand-in for lib/server/requireStaffSession.js: the test sets
// globalThis.__testSession to the session the route should see.
export async function verifyLoginSession() {
    return globalThis.__testSession;
}
