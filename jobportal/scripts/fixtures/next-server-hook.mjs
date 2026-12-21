// Test-only module hook: lets plain Node load proxy.js, which imports
// "next/server" the way Next.js resolves it (Node needs "next/server.js").
export async function resolve(specifier, context, next) {
    if (specifier === "next/server") return next("next/server.js", context);
    return next(specifier, context);
}
