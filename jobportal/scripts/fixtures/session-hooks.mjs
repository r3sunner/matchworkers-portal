// Test-only module hook: load an API route with a fake server-checked session
// (no Strapi login call). Used by scripts/test-candidate-access.mjs.
const FAKES = {
    "@/lib/server/requireStaffSession": new URL("./fake-session.mjs", import.meta.url).href,
};

export async function resolve(specifier, context, next) {
    if (FAKES[specifier]) return { url: FAKES[specifier], shortCircuit: true };
    return next(specifier, context);
}
