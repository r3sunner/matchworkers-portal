// Test-only in-memory stand-in for lib/server/portalStrapi.js (import runs only).
const db = (globalThis.__fakeRuns ??= { rows: [], next: 1 });

function matches(row, filters = {}) {
    for (const [field, cond] of Object.entries(filters)) {
        if (cond?.$in && !cond.$in.includes(row[field])) return false;
        if (cond?.$eq !== undefined && row[field] !== cond.$eq) return false;
    }
    return true;
}

export async function strapiFetchAll(path, { filters } = {}) {
    return db.rows
        .filter((r) => matches(r, filters))
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((r) => structuredClone(r));
}

export async function strapiRequest(path, { method = "GET", body } = {}) {
    const [, , id] = path.split("/");
    if (method === "POST") {
        const row = { ...structuredClone(body.data), documentId: `run${db.next}`, createdAt: db.next };
        db.next += 1;
        db.rows.push(row);
        return { data: structuredClone(row) };
    }
    const row = db.rows.find((r) => r.documentId === id);
    if (method === "PUT") {
        if (!row) return { data: null };
        Object.assign(row, structuredClone(body.data));
        return { data: structuredClone(row) };
    }
    return { data: row ? structuredClone(row) : null };
}
