// Test-only module hooks: load lib/server/importRunner.js with a fake Strapi
// and a fake import (no network). Used by scripts/test-import-runner.mjs.
const FAKES = {
    "@/lib/server/portalStrapi": new URL("./fake-portalStrapi.mjs", import.meta.url).href,
    "@/lib/server/recruitlyImport": new URL("./fake-recruitlyImport.mjs", import.meta.url).href,
};

export async function resolve(specifier, context, next) {
    if (FAKES[specifier]) return { url: FAKES[specifier], shortCircuit: true };
    return next(specifier, context);
}
