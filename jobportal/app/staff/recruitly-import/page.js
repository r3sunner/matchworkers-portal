"use client";

// Staff screen for the Recruitly import (Milestone 1, R1).
// Choose a portal client → link it to its Recruitly company once (can be
// changed or removed) → choose a Recruitly job → tick candidates.
// The Import action itself comes next.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ClipLoader } from "react-spinners";

function cls(...parts) {
    return parts.filter(Boolean).join(" ");
}

async function fetchJson(url, options) {
    const res = await fetch(url, { cache: "no-store", ...options });
    const json = await res.json().catch(() => null);

    // No answer from the portal itself (e.g. the web server gave up waiting: 502 / 504).
    if (!json) {
        throw new Error(
            `The portal did not answer in time (${res.status}). Wait a minute, reload the job and import again: candidates already imported come back as "updated", never duplicated.`
        );
    }

    if (!res.ok || !json?.ok) {
        throw new Error(json?.error || `Request failed (${res.status}).`);
    }

    return json;
}

// Review rows linked per request by "Link selected" (bulkLink), 3 at a time.
const IMPORT_BATCH = 3;
// Above this, the dialog says a large import takes a while (30 Recruitly calls a minute).
const LARGE_IMPORT = 10;
// The import runs on the server (POST /api/recruitly/import-runs/); the screen
// only reads its progress, every RUN_POLL_MS while it is going.
const RUN_POLL_MS = 4000;
const RUN_ACTIVE = ["queued", "running"];

function timeLeftText(seconds) {
    if (seconds == null) return "";
    const m = Math.max(1, Math.round(seconds / 60));
    return m >= 60 ? `about ${Math.floor(m / 60)} h ${m % 60} min left` : `about ${m} min left`;
}

function timeText(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

// Progress of the server-side import for the chosen job (or its last result).
function RunPanel({ run, onShowResult, onStop, stopping, onCarryOn, onRetryFailed }) {
    if (!run) return null;
    const active = RUN_ACTIVE.includes(run.state);
    const pct = run.total ? Math.round((run.position / run.total) * 100) : 0;
    if (active) {
        return (
            <div className="mb-4 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 font-medium">
                        <ClipLoader size={14} color="#0369a1" />
                        {run.state === "queued"
                            ? run.othersActive > 0
                                ? `Import of ${run.total} candidates starts in a moment – another import is finishing its current step…`
                                : `Import of ${run.total} candidates is waiting to start…`
                            : run.total && run.position >= run.total
                                ? `All ${run.total} done – trying the ones that failed once more…`
                                : `Importing ${run.position} of ${run.total} candidates${run.etaSeconds != null ? ` – ${timeLeftText(run.etaSeconds)}` : "…"}`}
                    </div>
                    <button
                        type="button"
                        disabled={stopping}
                        onClick={onStop}
                        className="rounded-lg border border-sky-300 bg-white px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50"
                    >
                        {stopping ? "Stopping…" : "Stop import"}
                    </button>
                </div>
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-sky-100">
                    <div className="h-full rounded-full bg-sky-600 transition-all" style={{ width: `${pct}%` }} />
                </div>
                <p className="mt-2 text-xs text-sky-800">
                    Started by {run.startedBy || "staff"} at {timeText(run.startedAt)}.
                    {run.othersActive > 0
                        ? ` ${run.othersActive === 1 ? "Another import is" : `${run.othersActive} other imports are`} running at the same time; they take turns, so each goes a little slower.`
                        : ""}
                </p>
            </div>
        );
    }
    const label =
        run.state === "done"
            ? `Last import: ${run.total} candidates, finished ${timeText(run.finishedAt)}`
            : run.state === "stopped"
                ? run.settled === false
                    ? `Stopping – finishing the candidates under way (${run.position} of ${run.total} so far)…`
                    : `Last import stopped at ${run.position} of ${run.total} (${timeText(run.finishedAt)})`
                : `Last import stopped at ${run.position} of ${run.total} because of a problem (${timeText(run.finishedAt)})`;
    return (
        <div className={cls(
            "mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm",
            run.state === "done" ? "border-gray-200 bg-gray-50 text-gray-700" : "border-amber-200 bg-amber-50 text-amber-900"
        )}>
            <span>{label} – by {run.startedBy || "staff"}.</span>
            <div className="flex gap-2">
                {run.failedIds?.length && onRetryFailed ? (
                    <button
                        type="button"
                        onClick={onRetryFailed}
                        title="Recruitly did not answer for these candidates (or their CV / photo), even after one more try"
                        className="rounded-lg border border-red-700 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                    >
                        Retry the {run.failedIds.length} failed
                    </button>
                ) : null}
                {run.remainingIds?.length && run.settled !== false ? (
                    <button
                        type="button"
                        onClick={onCarryOn}
                        className="rounded-lg border border-red-700 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                    >
                        Import the remaining {run.remainingIds.length}
                    </button>
                ) : null}
                {run.results?.length ? (
                    <button
                        type="button"
                        onClick={onShowResult}
                        className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-100"
                    >
                        Show result
                    </button>
                ) : null}
            </div>
        </div>
    );
}

const STAGE_LABEL = {
    "Suggested Candidate": "Suggested",
    "Shortlisted Candidate": "Shortlisted",
    "Requested Interview": "Requested Interview",
    Interviewed: "Interviewed",
    "Hired Candidate": "Offered",
    Immigration: "Immigration",
    Placed: "Placed",
};

const STAGE_STYLE = {
    "Suggested Candidate": "bg-sky-50 text-sky-700 ring-sky-200",
    "Shortlisted Candidate": "bg-indigo-50 text-indigo-700 ring-indigo-200",
    "Requested Interview": "bg-violet-50 text-violet-700 ring-violet-200",
    Interviewed: "bg-purple-50 text-purple-700 ring-purple-200",
    "Hired Candidate": "bg-amber-50 text-amber-700 ring-amber-200",
    Immigration: "bg-orange-50 text-orange-700 ring-orange-200",
    Placed: "bg-green-50 text-green-700 ring-green-200",
};

const STATUS_LABEL = {
    SOURCED: "Sourcing",
    APPLIED: "Preparing",
    SHORTLIST: "Matching",
    CV_SENT: "Selecting",
    INTERVIEW: "Offering",
    OFFER: "Immigration",
    PLACED: "Placed",
};

// Order in the table: importable first, then not shown yet, then removed.
const ACTION_ORDER = { show: 0, hide: 1, remove: 2 };

/* ------------------------------------------------------------------ */
/* Small building blocks                                               */
/* ------------------------------------------------------------------ */

function Spinner({ label }) {
    return (
        <div className="flex items-center gap-3 py-2 text-sm text-gray-600">
            <ClipLoader size={18} color="#b91c1c" speedMultiplier={1} />
            <span>{label}</span>
        </div>
    );
}

function ErrorBox({ message, onRetry }) {
    if (!message) return null;
    return (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            <span>{message}</span>
            {onRetry ? (
                <button
                    type="button"
                    onClick={onRetry}
                    className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                >
                    Try again
                </button>
            ) : null}
        </div>
    );
}

function FieldLabel({ step, children, done }) {
    return (
        <div className="mb-1.5 flex items-center gap-2">
            <span
                className={cls(
                    "flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold",
                    done ? "bg-red-700 text-white" : "bg-gray-200 text-gray-600"
                )}
            >
                {done ? "✓" : step}
            </span>
            <span className="text-sm font-semibold text-gray-800">{children}</span>
        </div>
    );
}

function Modal({ title, children, onClose, busy, wide = false }) {
    useEffect(() => {
        function onKey(e) {
            if (e.key === "Escape" && !busy) onClose();
        }
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [onClose, busy]);

    return (
        <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center"
            role="dialog"
            aria-modal="true"
            aria-label={title}
            onMouseDown={(e) => {
                if (e.target === e.currentTarget && !busy) onClose();
            }}
        >
            <div className="absolute inset-0 bg-black/50" />
            <div className={cls("relative w-full bg-white rounded-t-2xl sm:rounded-2xl shadow-xl p-5 sm:p-6 max-h-[92vh] overflow-y-auto", wide ? "sm:max-w-3xl" : "sm:max-w-lg")}>
                <div className="text-lg sm:text-xl text-red-700">{title}</div>
                <div className="mt-3">{children}</div>
            </div>
        </div>
    );
}

// Searchable dropdown that floats over the page (no layout shift), with
// keyboard support: ↑ ↓ to move, Enter to pick, Esc to close.
function SearchableSelect({ value, onChange, options, placeholder = "Select", disabled = false, emptyText = "No result found" }) {
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState("");
    const [active, setActive] = useState(0);
    const wrapRef = useRef(null);
    const listRef = useRef(null);

    useEffect(() => {
        function onDoc(e) {
            if (!wrapRef.current?.contains(e.target)) setOpen(false);
        }
        document.addEventListener("mousedown", onDoc);
        return () => document.removeEventListener("mousedown", onDoc);
    }, []);

    const selected = options.find((x) => String(x.value) === String(value));
    const filtered = options.filter((x) =>
        `${x.label} ${x.hint || ""}`.toLowerCase().includes(q.trim().toLowerCase())
    );

    function openList() {
        if (disabled) return;
        setQ("");
        setActive(0);
        setOpen(true);
    }

    function choose(opt) {
        onChange(opt.value);
        setOpen(false);
        setQ("");
    }

    function onKeyDown(e) {
        if (e.key === "Escape") {
            setOpen(false);
        } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => Math.min(i + 1, filtered.length - 1));
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
        } else if (e.key === "Enter" && filtered[active]) {
            e.preventDefault();
            choose(filtered[active]);
        }
    }

    useEffect(() => {
        listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
    }, [active]);

    return (
        <div ref={wrapRef} className="relative">
            <button
                type="button"
                disabled={disabled}
                onClick={() => (open ? setOpen(false) : openList())}
                aria-haspopup="listbox"
                aria-expanded={open}
                className={cls(
                    "w-full rounded-xl border bg-white px-3 py-2.5 text-left text-sm transition",
                    open ? "border-red-300 ring-2 ring-red-100" : "border-gray-300",
                    disabled ? "cursor-not-allowed bg-gray-50 opacity-60" : "hover:border-gray-400"
                )}
            >
                <span className="flex items-center justify-between gap-3">
                    <span className={cls("truncate", selected ? "text-gray-900" : "text-gray-400")}>
                        {selected ? selected.label : placeholder}
                        {selected?.hint ? <span className="ml-2 text-xs text-gray-500">{selected.hint}</span> : null}
                    </span>
                    <svg className="h-4 w-4 shrink-0 text-gray-400" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                        <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.06l3.71-3.83a.75.75 0 111.08 1.04l-4.25 4.39a.75.75 0 01-1.08 0L5.21 8.27a.75.75 0 01.02-1.06z" clipRule="evenodd" />
                    </svg>
                </span>
            </button>

            {open && !disabled ? (
                <div className="absolute left-0 right-0 z-40 mt-1.5 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-lg">
                    <div className="border-b border-gray-100 p-2">
                        <input
                            autoFocus
                            value={q}
                            onChange={(e) => {
                                setQ(e.target.value);
                                setActive(0);
                            }}
                            onKeyDown={onKeyDown}
                            placeholder="Type to search…"
                            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-red-300 focus:ring-2 focus:ring-red-100"
                        />
                    </div>
                    <div ref={listRef} role="listbox" className="max-h-64 overflow-y-auto p-1">
                        {filtered.map((opt, i) => (
                            <button
                                type="button"
                                role="option"
                                aria-selected={String(value) === String(opt.value)}
                                key={opt.value}
                                data-index={i}
                                onMouseEnter={() => setActive(i)}
                                onClick={() => choose(opt)}
                                className={cls(
                                    "flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm",
                                    i === active ? "bg-gray-50" : "",
                                    String(value) === String(opt.value) ? "text-red-700 font-medium" : "text-gray-800"
                                )}
                            >
                                <span className="truncate">{opt.label}</span>
                                <span className="flex shrink-0 items-center gap-2">
                                    {opt.hint ? <span className="text-xs text-gray-500">{opt.hint}</span> : null}
                                    {opt.badge ? (
                                        <span className="rounded-full bg-green-50 px-2 py-0.5 text-[11px] font-medium text-green-700 ring-1 ring-green-200">
                                            {opt.badge}
                                        </span>
                                    ) : null}
                                </span>
                            </button>
                        ))}

                        {filtered.length === 0 ? <div className="px-3 py-2 text-sm text-gray-500">{emptyText}</div> : null}
                    </div>
                </div>
            ) : null}
        </div>
    );
}

// Import result: what happened to the candidate's Full Candidate Profile (CV) and photo.
const FILE_STATUS = {
    added: "added",
    updated: "updated (newer file in Recruitly)",
    unchanged: "unchanged",
    missing: "none in Recruitly",
    failed: "could not be copied",
    unreadable: "not a picture (placeholder shown)",
};

const OUTCOME = {
    created: { label: "Created", style: "bg-green-50 text-green-700 ring-green-200" },
    updated: { label: "Updated", style: "bg-sky-50 text-sky-700 ring-sky-200" },
    review: { label: "Needs review", style: "bg-amber-50 text-amber-800 ring-amber-200" },
    skipped: { label: "Skipped", style: "bg-gray-100 text-gray-600 ring-gray-200" },
    failed: { label: "Failed", style: "bg-red-50 text-red-700 ring-red-200" },
    removed: { label: "Taken off job", style: "bg-gray-100 text-gray-700 ring-gray-300" },
};

// Counts for the result chips (the server's summary is rebuilt after each change).
function summarize(rows) {
    const count = (o) => rows.filter((r) => r.outcome === o).length;
    return {
        created: count("created"),
        updated: count("updated"),
        removed: count("removed"),
        review: count("review"),
        skipped: count("skipped"),
        failed: count("failed"),
        autoLinked: rows.filter((r) => r.autoLinked).length,
    };
}

const COMPARE_JOBS_SHOWN = 6;

// Linking a review row reuses what the import read; Recruitly is asked again only
// for the CV and photo (up to 2 requests). The portal sends at most 25 a minute.
const RECRUITLY_PER_MINUTE = 25;
const LINK_CALLS_PER_ROW = 2;

function minutesText(minutes) {
    const m = Math.max(1, Math.ceil(minutes));
    return m === 1 ? "about 1 minute" : `about ${m} minutes`;
}

// While something is saving: warn before the tab is closed, reloaded or left
// (browser "Leave site?") and before a menu link inside the portal is followed.
function useLeaveGuard(active) {
    useEffect(() => {
        if (!active) return undefined;
        const message = "The import is still running. If you leave now, the rest is not saved.";
        const onBeforeUnload = (e) => {
            e.preventDefault();
            e.returnValue = message;
            return message;
        };
        const onClick = (e) => {
            const a = e.target?.closest?.("a[href]");
            if (!a || a.target === "_blank" || e.defaultPrevented) return;
            if (!window.confirm(`${message} Leave this page anyway?`)) {
                e.preventDefault();
                e.stopPropagation();
            }
        };
        window.addEventListener("beforeunload", onBeforeUnload);
        document.addEventListener("click", onClick, true);
        return () => {
            window.removeEventListener("beforeunload", onBeforeUnload);
            document.removeEventListener("click", onClick, true);
        };
    }, [active]);
}

// Review row: the Recruitly candidate next to each possible portal match.
function CompareMatches({ row, jobRef }) {
    const matches = row.possibleMatches || [];
    const jobsOf = (m) => {
        const jobs = m.jobs || [];
        if (jobs.length <= COMPARE_JOBS_SHOWN) return jobs.join(", ");
        return `${jobs.slice(0, COMPARE_JOBS_SHOWN).join(", ")} +${jobs.length - COMPARE_JOBS_SHOWN} more`;
    };
    const lines = [
        ["Name", row.name, (m) => m.fullName],
        ["Number", row.reference, (m) => m.reference],
        ["Nationality", row.nationality, (m) => m.nationality],
        ["Jobs", jobRef, jobsOf],
    ];
    return (
        <div className="mt-2 overflow-x-auto rounded-lg border border-gray-200 bg-white">
            <table className="text-xs">
                <thead className="bg-gray-50 text-left">
                    <tr>
                        <th className="px-2 py-1" />
                        <th className="px-2 py-1 font-semibold text-gray-700">Recruitly</th>
                        {matches.map((m, i) => (
                            <th key={m.documentId} className="px-2 py-1 font-semibold text-gray-700">
                                Portal{matches.length > 1 ? ` ${i + 1}` : ""}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {lines.map(([label, mine, theirs]) => (
                        <tr key={label} className="border-t border-gray-100 align-top">
                            <td className="px-2 py-1 text-gray-500">{label}</td>
                            <td className="px-2 py-1 text-gray-900">{mine || "–"}</td>
                            {matches.map((m) => (
                                <td key={m.documentId} className="px-2 py-1 text-gray-900">
                                    {theirs(m) || "–"}
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

// Linked automatically (same name on this job): "Not the same person" puts the
// portal candidate back as it was and imports the Recruitly one as new.
function UndoAutoLink({ row, busy, working, onUndo }) {
    const [asking, setAsking] = useState(false);
    if (!asking) {
        return (
            <div className="mt-2">
                <button
                    type="button"
                    disabled={busy}
                    onClick={() => setAsking(true)}
                    className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                    Not the same person – undo link
                </button>
            </div>
        );
    }
    return (
        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-gray-700">
            <p>
                Only if <span className="font-semibold">{row.name}</span> is a <span className="font-semibold">different person</span> from
                the portal candidate <span className="font-semibold">{row.undo?.portalName || "linked"}</span>. That record is put back as it
                was before this import (details, CV, photo, old reference) and {row.name} is imported as a new candidate.
            </p>
            <div className="mt-2 flex gap-2">
                <button
                    type="button"
                    disabled={busy}
                    onClick={() => setAsking(false)}
                    className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                    Cancel
                </button>
                <button
                    type="button"
                    disabled={busy}
                    onClick={onUndo}
                    className="rounded-lg bg-red-700 px-3 py-1.5 font-medium text-white hover:bg-red-800 disabled:opacity-60"
                >
                    {working ? "Undoing…" : "Yes, different person – undo"}
                </button>
            </div>
        </div>
    );
}

// Review rows with exactly one possible portal match can be linked together:
// tick them (or Select all), then "Link selected".
function BulkLinkBar({ rows, picked, setPicked, busy, progress, onBulkLink }) {
    const [asking, setAsking] = useState(false);
    const chosen = rows.filter((r) => picked.includes(r.candidateId));
    return (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-gray-800">
            <div className="flex flex-wrap items-center gap-2">
                <span>
                    {rows.length} review {rows.length === 1 ? "row has" : "rows have"} one possible portal match. Tick the ones that are the
                    same person and link them together.
                </span>
                <button
                    type="button"
                    disabled={busy}
                    onClick={() => setPicked(rows.map((r) => r.candidateId))}
                    className="rounded-lg border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                    Select all ({rows.length})
                </button>
                <button
                    type="button"
                    disabled={busy || chosen.length === 0}
                    onClick={() => setPicked([])}
                    className="rounded-lg border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                    Clear
                </button>
                <button
                    type="button"
                    disabled={busy || chosen.length === 0}
                    onClick={() => setAsking(true)}
                    className="rounded-lg bg-red-700 px-3 py-1 text-xs font-medium text-white hover:bg-red-800 disabled:opacity-50"
                >
                    Link selected ({chosen.length})
                </button>
            </div>
            {progress ? (
                <p className="mt-2 text-xs text-gray-700">
                    Linking {Math.min(progress.done + 1, progress.total)}–{Math.min(progress.done + IMPORT_BATCH, progress.total)} of{" "}
                    {progress.total}…
                    {progress.leftMs ? ` ${minutesText(progress.leftMs / 60000)} left.` : ""}{" "}
                    Keep this page open until it finishes.
                </p>
            ) : null}
            {asking && !progress ? (
                <div className="mt-2 rounded-lg border border-amber-300 bg-white p-3 text-xs text-gray-700">
                    <p>
                        Link the <span className="font-semibold">{chosen.length}</span> ticked Recruitly{" "}
                        {chosen.length === 1 ? "candidate" : "candidates"} to the portal candidate shown next to each? Each portal record is
                        updated from Recruitly and gets the CA number; its old reference is kept. Nothing new is created. Each link can be
                        undone later.
                    </p>
                    <p className="mt-1 text-gray-600">
                        Takes up to {minutesText((chosen.length * LINK_CALLS_PER_ROW) / RECRUITLY_PER_MINUTE)}. Keep this page open until it
                        finishes.
                    </p>
                    <div className="mt-2 flex gap-2">
                        <button
                            type="button"
                            onClick={() => setAsking(false)}
                            className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            disabled={busy || chosen.length === 0}
                            onClick={() => {
                                setAsking(false);
                                onBulkLink(chosen);
                            }}
                            className="rounded-lg bg-red-700 px-3 py-1.5 font-medium text-white hover:bg-red-800 disabled:opacity-60"
                        >
                            Yes, link {chosen.length}
                        </button>
                    </div>
                </div>
            ) : null}
        </div>
    );
}

// Name-only review row: staff decide. "Same person – link" updates and links
// the chosen portal candidate; "Import as new candidate" creates a new one
// (a different person with a similar name). Each asks once more before saving.
function ReviewActions({ row, busy, working, onResolve }) {
    const [asking, setAsking] = useState(null); // { kind: "link", match } | { kind: "new" }
    const matches = row.possibleMatches || [];

    if (asking) {
        const link = asking.kind === "link";
        return (
            <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-gray-700">
                {link ? (
                    <p>
                        Link <span className="font-semibold">{row.name}</span> to the portal candidate{" "}
                        <span className="font-semibold">
                            {asking.match.fullName}
                            {asking.match.reference ? ` (${asking.match.reference})` : ""}
                        </span>
                        ? That record is updated from Recruitly and gets the CA number; its old reference is kept. Nothing new is
                        created.
                    </p>
                ) : (
                    <p>
                        Only if <span className="font-semibold">{row.name}</span> is a{" "}
                        <span className="font-semibold">different person</span> from the portal candidate
                        {matches.length === 1 ? "" : "s"} above. A new candidate is created.
                    </p>
                )}
                <div className="mt-2 flex gap-2">
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => setAsking(null)}
                        className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => onResolve(link ? { linkTo: asking.match.documentId } : { asNew: true })}
                        className="rounded-lg bg-red-700 px-3 py-1.5 font-medium text-white hover:bg-red-800 disabled:opacity-60"
                    >
                        {working ? "Importing…" : link ? "Yes, same person – link" : "Yes, different person – create"}
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="mt-2 flex flex-wrap gap-2">
            {matches.map((m) => (
                <button
                    key={m.documentId}
                    type="button"
                    disabled={busy}
                    onClick={() => setAsking({ kind: "link", match: m })}
                    className="rounded-lg border border-green-300 bg-white px-3 py-1.5 text-xs font-medium text-green-800 hover:bg-green-50 disabled:opacity-50"
                >
                    {/* Name and reference: several portal candidates can share a name. */}
                    Same person – link to {m.fullName || "this candidate"}
                    {m.reference ? ` (${m.reference})` : ""}
                </button>
            ))}
            <button
                type="button"
                disabled={busy}
                onClick={() => setAsking({ kind: "new" })}
                className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
                Import as new candidate
            </button>
        </div>
    );
}

function ImportResult({ result, onResolve, onBulkLink, onUndo, resolvingId, bulkProgress }) {
    const s = result?.summary || {};
    const rows = result?.results || [];
    const busy = Boolean(resolvingId) || Boolean(bulkProgress);
    const jobRef = result?.job?.referenceNo || "this job";
    const [picked, setPicked] = useState([]); // review rows ticked for "Link selected"
    // Only rows whose one possible match is not offered to another row too (two
    // Recruitly people with the same name): those are decided one by one.
    const single = rows.filter((r) => r.outcome === "review" && r.nameOnly && (r.possibleMatches || []).length === 1);
    const matchCount = new Map();
    for (const r of single) matchCount.set(r.possibleMatches[0].documentId, (matchCount.get(r.possibleMatches[0].documentId) || 0) + 1);
    const bulkRows = onBulkLink ? single.filter((r) => matchCount.get(r.possibleMatches[0].documentId) === 1) : [];
    const togglePick = (id) => setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    // Result labels filter the list (a big job has hundreds of rows): "all", an
    // outcome, or "autoLinked".
    const [filter, setFilter] = useState("all");
    const shown = filter === "all" ? rows : rows.filter((r) => (filter === "autoLinked" ? r.autoLinked : r.outcome === filter));
    const chip = (key, label, style) => (
        <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => setFilter(filter === key && key !== "all" ? "all" : key)}
            className={cls(
                "rounded-full px-3 py-1 font-medium ring-1",
                style,
                filter === key ? "ring-2 ring-gray-800" : "hover:brightness-95"
            )}
        >
            {label}
        </button>
    );
    return (
        <div aria-live="polite">
            {result?.job ? (
                <p className="mb-3 text-sm text-gray-700">
                    Portal job <span className="font-semibold">{result.job.referenceNo || result.job.title}</span>{" "}
                    {result.job.created ? "was created for this client." : "was updated."}
                </p>
            ) : null}
            {/* Stays at the top of the window while the list scrolls. */}
            <div className="sticky -top-5 sm:-top-6 z-10 -mx-1 bg-white px-1 pb-2 pt-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-gray-500">Show:</span>
                    {chip("all", `All ${rows.length}`, "bg-white text-gray-700 ring-gray-300")}
                    {["review", "created", "updated", "removed", "skipped", "failed"].map((k) =>
                        s[k] ? chip(k, `${s[k]} ${OUTCOME[k].label.toLowerCase()}`, OUTCOME[k].style) : null
                    )}
                    {s.autoLinked
                        ? chip("autoLinked", `${s.autoLinked} linked automatically (same name on ${jobRef})`, "bg-sky-50 text-sky-700 ring-sky-200")
                        : null}
                </div>
                {bulkRows.length ? (
                    <BulkLinkBar
                        rows={bulkRows}
                        picked={picked}
                        setPicked={setPicked}
                        busy={busy}
                        progress={bulkProgress}
                        onBulkLink={onBulkLink}
                    />
                ) : null}
            </div>
            <div className="mt-4 overflow-x-auto rounded-xl border border-gray-200">
                <table className="min-w-full text-sm">
                    <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
                        <tr>
                            <th className="min-w-[10rem] px-4 py-3 font-semibold">Candidate</th>
                            <th className="whitespace-nowrap px-3 py-3 font-semibold">Result</th>
                            <th className="px-3 py-3 font-semibold">Details</th>
                        </tr>
                    </thead>
                    <tbody>
                        {shown.length === 0 ? (
                            <tr>
                                <td colSpan={3} className="px-4 py-6 text-center text-sm text-gray-500">
                                    Nothing left here.{" "}
                                    <button type="button" onClick={() => setFilter("all")} className="font-medium text-red-700 hover:underline">
                                        Show all
                                    </button>
                                </td>
                            </tr>
                        ) : null}
                        {shown.map((r) => (
                            <tr key={r.candidateId} className="border-t border-gray-100 align-top">
                                <td className="px-4 py-3">
                                    <div className="flex items-start gap-2">
                                        {bulkRows.includes(r) ? (
                                            <input
                                                type="checkbox"
                                                className="mt-1 h-4 w-4 accent-red-700"
                                                aria-label={`Tick ${r.name || r.candidateId} to link`}
                                                checked={picked.includes(r.candidateId)}
                                                disabled={busy}
                                                onChange={() => togglePick(r.candidateId)}
                                            />
                                        ) : null}
                                        <div>
                                            <div className="font-medium text-gray-900">{r.name || r.candidateId}</div>
                                            {r.reference ? <div className="text-xs text-gray-500">{r.reference}</div> : null}
                                        </div>
                                    </div>
                                </td>
                                <td className="px-3 py-3">
                                    <span className={cls("inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ring-1", OUTCOME[r.outcome]?.style)}>
                                        {OUTCOME[r.outcome]?.label || r.outcome}
                                    </span>
                                </td>
                                <td className="px-3 py-3 text-xs text-gray-600">
                                    {r.outcome === "updated" && r.autoLinked ? (
                                        <div className="font-medium text-sky-800">
                                            Linked automatically to {r.undo?.portalName || "the portal candidate"} ({r.matchedBy})
                                        </div>
                                    ) : r.outcome === "updated" && r.matchedBy ? (
                                        <div>Matched existing candidate by {r.matchedBy}</div>
                                    ) : null}
                                    {r.stageNote ? <div className="text-gray-800">{r.stageNote}</div> : null}
                                    {r.files ? (
                                        <div className="text-gray-600">
                                            CV: {FILE_STATUS[r.files.cv] || r.files.cv} · Photo:{" "}
                                            {r.files.photo === "missing" ? "none in Recruitly (placeholder shown)" : FILE_STATUS[r.files.photo] || r.files.photo}
                                        </div>
                                    ) : null}
                                    {r.reason ? <div>{r.reason}</div> : null}
                                    {r.outcome === "review" && r.nameOnly && (r.possibleMatches || []).length ? (
                                        <CompareMatches row={r} jobRef={jobRef} />
                                    ) : null}
                                    {(r.outcome === "review" && r.nameOnly ? [] : r.possibleMatches || []).map((m) => (
                                        <div key={m.documentId} className="text-gray-500">
                                            Possible match: {m.fullName || "(no name)"}
                                            {m.reference ? ` (${m.reference})` : ""}
                                        </div>
                                    ))}
                                    {(r.notes || []).map((n) => (
                                        <div key={n} className="text-amber-700">
                                            {n}
                                        </div>
                                    ))}
                                    {r.outcome === "review" && r.nameOnly && onResolve ? (
                                        <ReviewActions
                                            row={r}
                                            busy={busy}
                                            working={resolvingId === r.candidateId}
                                            onResolve={(choice) => onResolve(r.candidateId, choice)}
                                        />
                                    ) : null}
                                    {r.outcome === "updated" && r.undo && onUndo ? (
                                        <UndoAutoLink
                                            row={r}
                                            busy={busy}
                                            working={resolvingId === r.candidateId}
                                            onUndo={() => onUndo(r)}
                                        />
                                    ) : null}
                                    {r.resolveError ? <div className="mt-1 text-red-700">{r.resolveError}</div> : null}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            
        </div>
    );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

// Join step: which portal job this Recruitly job belongs to. Shown until the
// Recruitly job is linked; after the first import it goes there automatically.
const PICKER_SHORT_LIST = 6;
// A portal job whose title is this close (0..1), and clearly closer than the next
// one, is ticked in advance; staff still click Link and confirm.
const PRESELECT_SIMILARITY = 0.8;

// The option to tick in advance, or "" when there is no clear best match.
function preselectFor(options) {
    const [best, next] = options || [];
    if (!best || best.similarity < PRESELECT_SIMILARITY) return "";
    if (next && next.similarity >= best.similarity) return "";
    return best.documentId;
}

function PortalJobPicker({ state, choice, onChoose, onRetry, onLink, linking, linkError, changing, onChange, onCancelChange, onUnlink }) {
    const [showAll, setShowAll] = useState(false);
    const [q, setQ] = useState("");

    if (state.loading) return <Spinner label="Loading this client's portal jobs…" />;
    if (state.error) return <ErrorBox message={state.error} onRetry={onRetry} />;
    if (state.linked && !changing) {
        return (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
                <span>
                    Imports go to portal job{" "}
                    <span className="font-semibold">
                        {state.linked.referenceNo ? `${state.linked.referenceNo} – ` : ""}
                        {state.linked.title}
                    </span>
                    .
                </span>
                {state.linked.locked ? (
                    <span className="text-xs text-green-900/70">
                        Candidates have been imported to this job, so the link can&apos;t be changed here. Ask your
                        administrator if it is wrong.
                    </span>
                ) : (
                    <span className="flex items-center gap-4">
                        <button type="button" onClick={onChange} className="text-sm font-medium text-gray-700 hover:underline">
                            Change
                        </button>
                        <button type="button" onClick={onUnlink} className="text-sm font-medium text-red-700 hover:underline">
                            Remove link
                        </button>
                    </span>
                )}
            </div>
        );
    }

    const options = state.options || [];
    if (!state.linked && options.length === 0) {
        return (
            <div className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700">
                This client has no portal job that is not linked to Recruitly, so a{" "}
                <span className="font-semibold">new portal job</span> is created automatically with the first import. Later
                imports of this Recruitly job go there too.
            </div>
        );
    }
    const preselected = preselectFor(options);
    const needle = q.trim().toLowerCase();
    const filtered = needle
        ? options.filter((o) => `${o.referenceNo} ${o.title}`.toLowerCase().includes(needle))
        : options;
    const shown = showAll || needle ? filtered : filtered.slice(0, PICKER_SHORT_LIST);

    const radio = (value, content, key) => (
        <label
            key={key}
            className={cls(
                "flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 text-sm",
                choice === value ? "border-red-300 bg-red-50" : "border-gray-200 bg-white hover:bg-gray-50"
            )}
        >
            <input
                type="radio"
                name="portal-job"
                className="mt-1"
                checked={choice === value}
                onChange={() => onChoose(value)}
            />
            <span className="min-w-0 flex-1">{content}</span>
        </label>
    );

    return (
        <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4">
            <h3 className="text-sm font-semibold text-gray-900">Which portal job is this?</h3>
            {changing && state.linked ? (
                <p className="mt-1 text-xs text-gray-600">
                    Now linked to{" "}
                    <span className="font-semibold">
                        {state.linked.referenceNo ? `${state.linked.referenceNo} – ` : ""}
                        {state.linked.title}
                    </span>
                    . Choose another portal job for future imports. Candidates already imported stay on the current job.
                </p>
            ) : null}
            <p className={cls("mt-1 text-xs text-gray-600", changing && state.linked ? "hidden" : "")}>
                This Recruitly job is not linked to a portal job yet. If the job already exists in the portal, choose it:
                everything on it is kept and imported candidates are added to it. If not, create a new one. This is done
                once; later imports go there automatically. The candidates are shown after this step.
            </p>

            {options.length > PICKER_SHORT_LIST ? (
                <input
                    type="search"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="Search this client's portal jobs…"
                    className="mt-3 w-full rounded-lg border border-gray-200 px-3 py-2 text-sm"
                />
            ) : null}

            <div className="mt-3 space-y-2">
                {shown.map((o) =>
                    radio(
                        o.documentId,
                        <>
                            <span className="font-medium text-gray-900">{o.title || "(no title)"}</span>
                            {o.documentId === preselected ? (
                                <span className="ml-2 rounded-full bg-green-600 px-2 py-0.5 text-xs font-medium text-white">
                                    best match
                                </span>
                            ) : o.similarity >= 0.5 ? (
                                <span className="ml-2 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800">
                                    similar title
                                </span>
                            ) : null}
                            <span className="block text-xs text-gray-500">
                                {[o.referenceNo, o.statusList, `${o.candidateCount} ${o.candidateCount === 1 ? "candidate" : "candidates"}`]
                                    .filter(Boolean)
                                    .join(" · ")}
                            </span>
                        </>,
                        o.documentId
                    )
                )}
                {!showAll && !needle && filtered.length > PICKER_SHORT_LIST ? (
                    <button
                        type="button"
                        onClick={() => setShowAll(true)}
                        className="text-xs font-medium text-gray-600 underline hover:text-gray-800"
                    >
                        Show all {filtered.length} portal jobs of this client
                    </button>
                ) : null}
                {needle && filtered.length === 0 ? <p className="text-xs text-gray-500">No portal job found.</p> : null}
                {options.length === 0 ? (
                    <p className="text-xs text-gray-600">This client has no portal jobs that are not linked to Recruitly.</p>
                ) : null}
                {radio(
                    "new",
                    <>
                        <span className="font-medium text-gray-900">Create a new portal job</span>
                        <span className="block text-xs text-gray-500">The job is not in the portal yet.</span>
                    </>,
                    "new"
                )}
            </div>

            <ErrorBox message={linkError} />
            <div className="mt-3 flex justify-end gap-2">
                {changing && state.linked ? (
                    <button
                        type="button"
                        disabled={linking}
                        onClick={onCancelChange}
                        className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                        Cancel
                    </button>
                ) : null}
                <button
                    type="button"
                    disabled={!choice || linking}
                    onClick={onLink}
                    className="rounded-lg bg-red-700 px-5 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-500"
                >
                    {choice === "new" ? "Create portal job" : "Link to this portal job"}
                </button>
            </div>
        </div>
    );
}

export default function RecruitlyImportPage() {
    const [clients, setClients] = useState([]);
    const [companies, setCompanies] = useState([]);
    const [loadingSetup, setLoadingSetup] = useState(true);
    const [setupError, setSetupError] = useState("");

    const [clientDocumentId, setClientDocumentId] = useState("");
    const [linkCompanyId, setLinkCompanyId] = useState("");
    const [changingLink, setChangingLink] = useState(false);
    const [confirm, setConfirm] = useState(null); // { kind: "link" | "unlink", companyId? }
    const [savingLink, setSavingLink] = useState(false);
    const [linkError, setLinkError] = useState("");
    const [notice, setNotice] = useState("");

    const [jobs, setJobs] = useState([]);
    const [loadingJobs, setLoadingJobs] = useState(false);
    const [jobsError, setJobsError] = useState("");
    const [jobId, setJobId] = useState("");

    const [pipeline, setPipeline] = useState(null);
    const [loadingPipeline, setLoadingPipeline] = useState(false);
    const [pipelineError, setPipelineError] = useState("");
    const [selected, setSelected] = useState([]);
    const [importing, setImporting] = useState(false);
    // Server-side import of the chosen job: its latest run (progress / result).
    const [run, setRun] = useState(null);
    const [stoppingRun, setStoppingRun] = useState(false);
    const runRequest = useRef(0);
    const runPanelRef = useRef(null); // scrolled into view when an import starts
    const watchingRun = useRef(""); // run started or watched here: its result opens when it ends
    const [importResult, setImportResult] = useState(null);
    const [importError, setImportError] = useState("");
    // Status column: review rows of the job's last runs, candidates put on the
    // portal job on this screen, the "Needs review" window and the list filter.
    const [reviews, setReviews] = useState([]);
    const [importedNow, setImportedNow] = useState(() => new Set());
    const [reviewRow, setReviewRow] = useState(null);
    const [statusFilter, setStatusFilter] = useState(""); // "" | "imported" | "review" | "notImported"
    // Join step: { loading, error, linked, options } and staff's choice ("" | "new" | portal job documentId).
    const [portalJobs, setPortalJobs] = useState({ loading: false, error: "", linked: null, options: [] });
    const [portalChoice, setPortalChoice] = useState("");
    const portalJobsRequest = useRef(0);
    const [linkingJob, setLinkingJob] = useState(false);
    const [jobLinkError, setJobLinkError] = useState("");
    const [changingJob, setChangingJob] = useState(false);
    const [resolvingId, setResolvingId] = useState(""); // review row being linked / imported as new
    const resolvingRef = useRef(false); // blocks a second click before the screen updates
    const [bulkProgress, setBulkProgress] = useState(null); // { done, total, startedAt, leftMs } while "Link selected" runs
    // The import itself runs on the server, so leaving the page does not stop it.
    useLeaveGuard(Boolean(bulkProgress) || Boolean(resolvingId));
    const runActive = Boolean(run && RUN_ACTIVE.includes(run.state));

    const setupRequest = useRef(0);
    const jobsRequest = useRef(0);
    const pipelineRequest = useRef(0);

    const loadSetup = useCallback(async () => {
        const request = ++setupRequest.current;
        setLoadingSetup(true);
        setSetupError("");
        try {
            const [clientsJson, companiesJson] = await Promise.all([
                fetchJson("/api/recruitly/clients/"),
                fetchJson("/api/recruitly/companies/"),
            ]);
            if (request !== setupRequest.current) return;
            setClients(clientsJson.clients || []);
            setCompanies(companiesJson.companies || []);
        } catch (error) {
            if (request === setupRequest.current) setSetupError(error.message);
        } finally {
            if (request === setupRequest.current) setLoadingSetup(false);
        }
    }, []);

    useEffect(() => {
        const timer = setTimeout(loadSetup, 0);
        return () => {
            clearTimeout(timer);
            setupRequest.current += 1;
        };
    }, [loadSetup]);

    // Success messages hide themselves after a few seconds.
    useEffect(() => {
        if (!notice) return undefined;
        const timer = setTimeout(() => setNotice(""), 4000);
        return () => clearTimeout(timer);
    }, [notice]);

    const client = useMemo(
        () => clients.find((c) => c.documentId === clientDocumentId) || null,
        [clients, clientDocumentId]
    );
    const linkedCompany = useMemo(
        () => companies.find((c) => c.id === client?.recruitlyCompanyId) || null,
        [companies, client]
    );
    const job = useMemo(() => jobs.find((j) => j.id === jobId) || null, [jobs, jobId]);

    const clientOptions = useMemo(
        () =>
            clients.map((c) => ({
                value: c.documentId,
                label: c.companyName || "(no name)",
                badge: c.recruitlyCompanyId ? "Linked" : "",
            })),
        [clients]
    );
    const linkedElsewhere = useMemo(
        () =>
            new Set(
                clients
                    .filter((c) => c.documentId !== clientDocumentId && c.recruitlyCompanyId)
                    .map((c) => c.recruitlyCompanyId)
            ),
        [clients, clientDocumentId]
    );
    const companyOptions = useMemo(
        () =>
            companies
                .filter((c) => !linkedElsewhere.has(c.id) && c.id !== client?.recruitlyCompanyId)
                .map((c) => ({
                    value: c.id,
                    label: c.name || "(no name)",
                    hint: `${c.jobCount} ${c.jobCount === 1 ? "job" : "jobs"}`,
                })),
        [companies, linkedElsewhere, client]
    );
    const jobOptions = useMemo(
        () =>
            jobs.map((j) => ({
                value: j.id,
                label: `${j.reference} – ${j.title}`,
                hint: j.statusName || "",
            })),
        [jobs]
    );
    const pendingCompany = useMemo(
        () => companies.find((c) => c.id === (confirm?.companyId || linkCompanyId)) || null,
        [companies, confirm, linkCompanyId]
    );

    function resetPipeline() {
        pipelineRequest.current += 1;
        setPipeline(null);
        setSelected([]);
        setPipelineError("");
        setLoadingPipeline(false);
        setImportResult(null);
        setImportError("");
        portalJobsRequest.current += 1;
        setPortalJobs({ loading: false, error: "", linked: null, options: [] });
        setPortalChoice("");
        setJobLinkError("");
        setChangingJob(false);
    }

    async function linkPortalJob() {
        if (!jobId || !portalChoice) return;
        setLinkingJob(true);
        setJobLinkError("");
        try {
            const json = await fetchJson(`/api/recruitly/jobs/${encodeURIComponent(jobId)}/portal-job/`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(
                    portalChoice === "new"
                        ? { clientDocumentId, createNew: true, replace: changingJob }
                        : { clientDocumentId, portalJobDocumentId: portalChoice, replace: changingJob }
                ),
            });
            setPortalChoice("");
            setChangingJob(false);
            setConfirm(null);
            resetPickerAfterSave();
            loadPortalJobs(jobId);
        } catch (error) {
            setJobLinkError(error.message);
            setConfirm(null);
        } finally {
            setLinkingJob(false);
        }
    }

    // Candidate list and selection belong to the old link; start them fresh.
    function resetPickerAfterSave() {
        setSelected([]);
        setImportResult(null);
        setImportError("");
    }

    async function unlinkPortalJob() {
        if (!jobId) return;
        setLinkingJob(true);
        setJobLinkError("");
        try {
            const json = await fetchJson(`/api/recruitly/jobs/${encodeURIComponent(jobId)}/portal-job/`, {
                method: "DELETE",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ clientDocumentId }),
            });
            portalJobsRequest.current += 1;
            setPortalJobs({ loading: false, error: "", linked: null, options: json.options || [] });
            setPortalChoice(preselectFor(json.options || []));
            setChangingJob(false);
            resetPickerAfterSave();
            setConfirm(null);
        } catch (error) {
            setJobLinkError(error.message);
            setConfirm(null);
        } finally {
            setLinkingJob(false);
        }
    }

    async function loadPortalJobs(nextJobId) {
        const request = ++portalJobsRequest.current;
        if (!nextJobId || !clientDocumentId) return;
        // A refresh of the same job keeps showing the current link while it loads.
        setPortalJobs((prev) =>
            prev.linked && nextJobId === jobId
                ? { ...prev, error: "" }
                : { loading: true, error: "", linked: null, options: [] }
        );
        try {
            const json = await fetchJson(
                `/api/recruitly/jobs/${encodeURIComponent(nextJobId)}/portal-job/?clientDocumentId=${encodeURIComponent(clientDocumentId)}`
            );
            if (request !== portalJobsRequest.current) return;
            setPortalJobs({ loading: false, error: "", linked: json.linked || null, options: json.options || [] });
            // Not linked: keep staff's tick on a refresh, else tick a clear best match.
            setPortalChoice((prev) => (json.linked ? "" : prev || preselectFor(json.options || [])));
        } catch (error) {
            if (request === portalJobsRequest.current) setPortalJobs({ loading: false, error: error.message, linked: null, options: [] });
        }
    }

    const loadJobs = useCallback(async (companyId) => {
        const request = ++jobsRequest.current;
        setJobs([]);
        setJobId("");
        resetPipeline();
        setJobsError("");
        if (!companyId) {
            setLoadingJobs(false);
            return;
        }

        setLoadingJobs(true);
        try {
            const json = await fetchJson(`/api/recruitly/jobs/?companyId=${encodeURIComponent(companyId)}`);
            if (request === jobsRequest.current) setJobs(json.jobs || []);
        } catch (error) {
            if (request === jobsRequest.current) setJobsError(error.message);
        } finally {
            if (request === jobsRequest.current) setLoadingJobs(false);
        }
    }, []);

    function selectClient(documentId) {
        setClientDocumentId(documentId);
        setLinkCompanyId("");
        setChangingLink(false);
        setLinkError("");
        setNotice("");
        const next = clients.find((c) => c.documentId === documentId);
        loadJobs(next?.recruitlyCompanyId || "");
    }

    async function loadPipeline(nextJobId, { fresh = false } = {}) {
        resetPipeline();
        if (!nextJobId) return;

        const request = pipelineRequest.current;
        setLoadingPipeline(true);
        try {
            const json = await fetchJson(
                `/api/recruitly/jobs/${encodeURIComponent(nextJobId)}/pipeline/${fresh ? "?fresh=1" : ""}`
            );
            if (request === pipelineRequest.current) setPipeline(json);
        } catch (error) {
            if (request === pipelineRequest.current) setPipelineError(error.message);
        } finally {
            if (request === pipelineRequest.current) setLoadingPipeline(false);
        }
    }

    function selectJob(nextJobId) {
        setJobId(nextJobId);
        runRequest.current += 1;
        watchingRun.current = "";
        setRun(null);
        setReviews([]);
        setImportedNow(new Set());
        setReviewRow(null);
        setStatusFilter("");
        loadPipeline(nextJobId);
        loadPortalJobs(nextJobId);
        loadRun(nextJobId, { withReviews: true });
    }

    // Reload / Retry: loadPipeline clears the portal job step, so read it again too
    // (it used to stay empty: "new portal job" shown, Import blocked).
    function reloadJob(options) {
        loadPipeline(jobId, options);
        loadPortalJobs(jobId);
    }

    async function saveLink(recruitlyCompanyId) {
        if (!client) return;
        setSavingLink(true);
        setLinkError("");

        try {
            const json = await fetchJson(`/api/recruitly/clients/${encodeURIComponent(client.documentId)}/`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ recruitlyCompanyId }),
            });
            const savedId = json.client.recruitlyCompanyId || null;
            setClients((prev) =>
                prev.map((c) => (c.documentId === client.documentId ? { ...c, recruitlyCompanyId: savedId } : c))
            );
            const savedName = companies.find((c) => c.id === savedId)?.name;
            setNotice(
                savedId
                    ? `${client.companyName} is now linked to ${savedName || "the Recruitly company"}.`
                    : `Link removed. ${client.companyName} is no longer linked to Recruitly.`
            );
            setLinkCompanyId("");
            setChangingLink(false);
            setConfirm(null);
            loadJobs(savedId || "");
        } catch (error) {
            setLinkError(error.message);
            setConfirm(null);
        } finally {
            setSavingLink(false);
        }
    }

    const entries = useMemo(
        () =>
            [...(pipeline?.entries || [])].sort(
                (a, b) => (ACTION_ORDER[a.action] ?? 9) - (ACTION_ORDER[b.action] ?? 9)
            ),
        [pipeline]
    );
    // Status per candidate: on the portal job (when the list was read, or put
    // there since on this screen / by the running import) → "imported"; else the
    // latest run held them back → "review"; else not imported yet.
    const reviewById = useMemo(() => new Map(reviews.map((r) => [String(r.candidateId), r])), [reviews]);
    // Candidates each run puts on the job are remembered for as long as the
    // job is open here (a later run, e.g. "Retry the N failed", has only its own).
    useEffect(() => {
        const done = (run?.results || [])
            .filter((r) => r.outcome === "created" || r.outcome === "updated")
            .map((r) => String(r.candidateId));
        if (!done.length) return;
        setImportedNow((prev) => (done.every((id) => prev.has(id)) ? prev : new Set([...prev, ...done])));
    }, [run]);
    const statusOf = useCallback(
        (e) => {
            const id = String(e.candidateId || "");
            if (e.onPortalJob || importedNow.has(id)) return "imported";
            if (reviewById.has(id)) return "review";
            return "notImported";
        },
        [importedNow, reviewById]
    );
    const statusCount = useMemo(() => {
        const count = { imported: 0, review: 0, notImported: 0 };
        for (const e of entries) if (e.action === "show") count[statusOf(e)] += 1;
        return count;
    }, [entries, statusOf]);
    const shownEntries = statusFilter ? entries.filter((e) => e.action === "show" && statusOf(e) === statusFilter) : entries;

    function markImported(candidateIds) {
        setImportedNow((prev) => new Set([...prev, ...candidateIds.map(String)]));
        setReviews((prev) => prev.filter((r) => !candidateIds.map(String).includes(String(r.candidateId))));
    }

    // "Needs review" window: same decision as on the import result
    // (Same person – link / Import as new candidate), one candidate at a time.
    async function resolveFromList(candidateId, choice) {
        if (!jobId || !candidateId || resolvingRef.current) return;
        resolvingRef.current = true;
        setResolvingId(candidateId);
        try {
            const json = await fetchJson("/api/recruitly/import/", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    jobId,
                    clientDocumentId,
                    candidateIds: [candidateId],
                    ...(choice?.linkTo ? { linkTo: { [candidateId]: choice.linkTo } } : { newCandidateIds: [candidateId] }),
                    freshPipeline: false,
                }),
            });
            const row = (json.results || []).find((r) => r.candidateId === candidateId);
            if (row && (row.outcome === "created" || row.outcome === "updated")) {
                markImported([candidateId]);
                setReviewRow(null);
            } else if (row) {
                setReviewRow({ ...row, resolveError: row.outcome === "review" ? "" : row.reason || "Not imported. Please try again." });
                if (row.outcome === "review") setReviews((prev) => prev.map((r) => (r.candidateId === candidateId ? row : r)));
            }
        } catch (error) {
            setReviewRow((prev) => (prev ? { ...prev, resolveError: error.message } : prev));
        } finally {
            resolvingRef.current = false;
            setResolvingId("");
        }
    }

    const importable = shownEntries.filter((e) => e.action === "show");
    const allSelected = importable.length > 0 && importable.every((e) => selected.includes(e.pipelineId));
    const someSelected = selected.length > 0 && !allSelected;

    const selectAllRef = useRef(null);
    useEffect(() => {
        if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected;
    }, [someSelected]);

    function toggle(pipelineId) {
        setSelected((prev) =>
            prev.includes(pipelineId) ? prev.filter((id) => id !== pipelineId) : [...prev, pipelineId]
        );
    }

    function toggleAll() {
        setSelected(allSelected ? [] : importable.map((e) => e.pipelineId));
    }

    function showRunResult(r) {
        if (!r) return;
        const rows = r.results || [];
        setImportResult(rows.length ? { job: r.job, results: rows, recruitlyCalls: r.recruitlyCalls, summary: summarize(rows) } : null);
        setImportError(
            r.state === "failed"
                ? `The import stopped at ${r.position} of ${r.total}: ${r.lastError || "a problem with Recruitly or the portal"}. ${rows.length ? "The candidates listed below were already imported. " : ""}Use “Import the remaining” to finish.`
                : ""
        );
        setConfirm({ kind: "result" });
    }

    // Latest server-side run for a job (on choosing the job and while it runs).
    const loadRun = useCallback(async (forJobId, { withReviews = false } = {}) => {
        if (!forJobId) return null;
        const request = ++runRequest.current;
        try {
            const json = await fetchJson(
                `/api/recruitly/import-runs/?jobId=${encodeURIComponent(forJobId)}${withReviews ? "&reviews=1" : ""}`
            );
            if (request !== runRequest.current) return null;
            setRun(json.run);
            if (withReviews) setReviews(Array.isArray(json.reviews) ? json.reviews : []);
            return json.run;
        } catch {
            return null; // progress is read again on the next poll
        }
    }, []);

    // While the job's import runs: read progress every few seconds; when it
    // ends, open the result (if it was started or watched on this screen).
    useEffect(() => {
        if (!runActive || !jobId) return undefined;
        watchingRun.current = run.id;
        const timer = setInterval(async () => {
            const r = await loadRun(jobId);
            if (r && !RUN_ACTIVE.includes(r.state) && watchingRun.current === r.id) {
                watchingRun.current = "";
                setSelected([]);
                showRunResult(r);
                loadRun(jobId, { withReviews: true }); // "Needs review" in the list
                // Imported candidates lock the portal job link (no Change / Remove link).
                loadPortalJobs(jobId);
            }
        }, RUN_POLL_MS);
        return () => clearInterval(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [runActive, jobId, run?.id, loadRun]);

    async function startImport(candidateIds) {
        if (!jobId || candidateIds.length === 0) return;
        setImporting(true);
        setImportError("");
        setImportResult(null);
        try {
            const json = await fetchJson("/api/recruitly/import-runs/", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ jobId, clientDocumentId, candidateIds }),
            });
            runRequest.current += 1; // a progress read already on its way is older
            watchingRun.current = json.run?.id || "";
            setRun(json.run);
            setConfirm(null);
            // The Import button sits at the bottom of a long list: bring the
            // progress panel into view so staff see the import has started.
            setTimeout(() => runPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
        } catch (error) {
            setImportError(error.message);
            setConfirm({ kind: "result" });
            loadRun(jobId); // e.g. one is already running: show it
        } finally {
            setImporting(false);
        }
    }

    function runImport() {
        const candidateIds = entries
            .filter((e) => selected.includes(e.pipelineId) && e.action === "show" && e.candidateId)
            .map((e) => e.candidateId);
        if (!portalJobs.linked && !autoCreateJob) return;
        startImport(candidateIds);
    }

    function carryOnRun() {
        if (!run?.remainingIds?.length) return;
        setConfirm(null);
        startImport(run.remainingIds);
    }

    // Finished run with candidates that still failed after the automatic retry.
    function retryFailed() {
        if (!run?.failedIds?.length || runActive) return;
        setConfirm(null);
        startImport(run.failedIds);
    }

    // "Stop import" on the panel asks first (portal dialog, not the browser's).
    function askStopRun() {
        if (!run?.id || stoppingRun) return;
        setConfirm({ kind: "stopRun" });
    }

    async function stopRunNow() {
        if (!run?.id || stoppingRun) return;
        setStoppingRun(true);
        try {
            const json = await fetchJson(`/api/recruitly/import-runs/${encodeURIComponent(run.id)}/stop/`, { method: "POST" });
            runRequest.current += 1;
            watchingRun.current = "";
            setRun(json.run);
            loadPortalJobs(jobId);
            // The batch already under way finishes first (it can wait on Recruitly's
            // limit for a while): read the count again until it stops changing.
            const stoppedJob = jobId;
            const startedAt = Date.now();
            const settle = async () => {
                if (Date.now() - startedAt > 180000) return;
                const r = await loadRun(stoppedJob);
                if (r && r.state === "stopped" && !r.settled) setTimeout(settle, 4000);
            };
            setTimeout(settle, 2000);
        } catch (error) {
            setNotice(error.message);
        } finally {
            setStoppingRun(false);
            setConfirm(null);
        }
    }

    // Review row → "Same person – link" ({ linkTo: portal documentId }) or "Import as
    // new candidate" ({ asNew: true }): imports that one candidate, then replaces
    // its row in the result.
    // Replaces result rows (by Recruitly candidate ID) and recounts the chips.
    function replaceRows(change) {
        setImportResult((prev) => {
            if (!prev) return prev;
            const results = prev.results.map((r) => (r.outcome !== "removed" && change(r)) || r);
            return { ...prev, results, summary: summarize(results) };
        });
    }

    async function resolveReview(candidateId, choice) {
        // One review row at a time: all review buttons wait until this one is saved.
        if (!jobId || !candidateId || resolvingRef.current) return;
        resolvingRef.current = true;
        setResolvingId(candidateId);
        const patch = (row) => replaceRows((r) => (r.candidateId === candidateId ? row(r) : null));
        try {
            const json = await fetchJson("/api/recruitly/import/", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    jobId,
                    clientDocumentId,
                    candidateIds: [candidateId],
                    ...(choice?.linkTo ? { linkTo: { [candidateId]: choice.linkTo } } : { newCandidateIds: [candidateId] }),
                    freshPipeline: false,
                }),
            });
            const row = (json.results || []).find((r) => r.candidateId === candidateId);
            if (row) patch(() => row);
            if (row && (row.outcome === "created" || row.outcome === "updated")) markImported([candidateId]);
        } catch (error) {
            patch((r) => ({ ...r, resolveError: error.message }));
        } finally {
            resolvingRef.current = false;
            setResolvingId("");
        }
    }

    // "Link selected": each ticked review row is linked to its one possible portal
    // match, IMPORT_BATCH per request (the server saves them one by one, one job
    // at a time). Stops at the first error; rows already linked stay linked.
    async function bulkLink(rows) {
        if (!jobId || !rows.length || resolvingRef.current) return;
        resolvingRef.current = true;
        const startedAt = Date.now();
        setBulkProgress({ done: 0, total: rows.length, startedAt });
        try {
            for (let i = 0; i < rows.length; i += IMPORT_BATCH) {
                const part = rows.slice(i, i + IMPORT_BATCH);
                try {
                    const json = await fetchJson("/api/recruitly/import/", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            jobId,
                            clientDocumentId,
                            candidateIds: part.map((r) => r.candidateId),
                            linkTo: Object.fromEntries(part.map((r) => [r.candidateId, r.possibleMatches[0].documentId])),
                            freshPipeline: false,
                        }),
                    });
                    const byId = new Map((json.results || []).map((r) => [r.candidateId, r]));
                    replaceRows((r) => byId.get(r.candidateId) || null);
                } catch (error) {
                    const failed = new Set(rows.slice(i).map((r) => r.candidateId));
                    replaceRows((r) => (failed.has(r.candidateId) ? { ...r, resolveError: `Not linked: ${error.message}` } : null));
                    break;
                }
                const done = Math.min(i + IMPORT_BATCH, rows.length);
                const leftMs = ((Date.now() - startedAt) / done) * (rows.length - done);
                setBulkProgress({ done, total: rows.length, startedAt, leftMs });
            }
        } finally {
            resolvingRef.current = false;
            setBulkProgress(null);
        }
    }

    // "Not the same person" on an automatically linked row.
    async function undoAutoLink(row) {
        if (!jobId || !row?.undo || resolvingRef.current) return;
        resolvingRef.current = true;
        setResolvingId(row.candidateId);
        const patch = (next) => replaceRows((r) => (r.candidateId === row.candidateId ? next(r) : null));
        try {
            const json = await fetchJson("/api/recruitly/import/", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    jobId,
                    clientDocumentId,
                    undoLink: { candidateId: row.candidateId, portalDocumentId: row.undo.portalDocumentId, before: row.undo.before },
                }),
            });
            const next = (json.results || []).find((r) => r.candidateId === row.candidateId);
            if (next) patch(() => next);
        } catch (error) {
            patch((r) => ({ ...r, resolveError: error.message }));
        } finally {
            resolvingRef.current = false;
            setResolvingId("");
        }
    }

    const isLinked = Boolean(client?.recruitlyCompanyId);
    const chosenPortalJob = portalJobs.options.find((o) => o.documentId === portalChoice) || null;
    // Nothing to choose from: the import creates the portal job (server checks it too).
    const autoCreateJob =
        Boolean(job) && !portalJobs.loading && !portalJobs.error && !portalJobs.linked && portalJobs.options.length === 0;
    const showLinkPicker = client && (!isLinked || changingLink);

    return (
        <>
            <div className="topHeading">Import from Recruitly</div>

            <div className="w-full mx-auto p-4 space-y-5">
                <p className="text-sm text-gray-600">
                    Choose a client and one of its Recruitly jobs, then tick the candidates to add to the portal.
                    Only candidates from &quot;Sent to Client&quot; onwards can be imported.
                </p>

                <ErrorBox message={setupError} onRetry={loadSetup} />

                {/* ---------------- Choose job ---------------- */}
                <section className="rounded-2xl border border-gray-200 bg-white p-5">
                    <h2 className="mb-4 text-base font-semibold text-gray-900">Choose a job</h2>

                    {loadingSetup ? (
                        <Spinner label="Loading clients and Recruitly companies…" />
                    ) : (
                        <div className="grid gap-5 lg:grid-cols-3">
                            {/* 1. Client */}
                            <div className="min-w-0">
                                <FieldLabel step={1} done={Boolean(client)}>
                                    Portal client
                                </FieldLabel>
                                <SearchableSelect
                                    value={clientDocumentId}
                                    onChange={selectClient}
                                    options={clientOptions}
                                    placeholder="Select a client"
                                    emptyText="No client found"
                                />
                            </div>

                            {/* 2. Recruitly company */}
                            <div className="min-w-0">
                                <FieldLabel step={2} done={isLinked && !changingLink}>
                                    Recruitly company
                                </FieldLabel>

                                {!client ? (
                                    <div className="rounded-xl border border-dashed border-gray-300 px-3 py-2.5 text-sm text-gray-400">
                                        Select a client first
                                    </div>
                                ) : null}

                                {client && isLinked && !changingLink ? (
                                    <div className="rounded-xl border border-green-200 bg-green-50/60 py-1 pl-3 pr-1">
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="flex min-w-0 items-center gap-2">
                                                <span className="truncate text-sm font-medium text-gray-900">
                                                    {linkedCompany?.name || "Recruitly company (no jobs listed)"}
                                                </span>
                                                <span className="shrink-0 rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-medium text-green-700">
                                                    Linked
                                                </span>
                                            </div>
                                            <div className="flex shrink-0 items-center">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setChangingLink(true);
                                                        setNotice("");
                                                    }}
                                                    className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-white"
                                                >
                                                    Change
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => setConfirm({ kind: "unlink" })}
                                                    className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-white"
                                                >
                                                    Remove link
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                ) : null}

                                {showLinkPicker ? (
                                    <div className="space-y-2">
                                        <SearchableSelect
                                            value={linkCompanyId}
                                            onChange={setLinkCompanyId}
                                            options={companyOptions}
                                            placeholder="Search Recruitly companies"
                                            disabled={savingLink}
                                            emptyText="No company found (or already linked to another client)"
                                        />
                                        <div className="flex flex-wrap items-center gap-2">
                                            <button
                                                type="button"
                                                disabled={!linkCompanyId || savingLink}
                                                onClick={() => setConfirm({ kind: "link", companyId: linkCompanyId })}
                                                className="rounded-lg bg-red-700 px-3.5 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-500"
                                            >
                                                Link company
                                            </button>
                                            {changingLink ? (
                                                <button
                                                    type="button"
                                                    disabled={savingLink}
                                                    onClick={() => {
                                                        setChangingLink(false);
                                                        setLinkCompanyId("");
                                                    }}
                                                    className="rounded-lg border border-gray-200 px-3.5 py-2 text-sm text-gray-700 hover:bg-gray-50"
                                                >
                                                    Cancel
                                                </button>
                                            ) : null}
                                        </div>
                                        <p className="text-xs text-gray-500">
                                            {changingLink
                                                ? "Pick a different Recruitly company for this client."
                                                : "Not linked yet. Link it once; it is remembered next time."}
                                        </p>
                                    </div>
                                ) : null}
                            </div>

                            {/* 3. Job */}
                            <div className="min-w-0">
                                <FieldLabel step={3} done={Boolean(job)}>
                                    Recruitly job
                                </FieldLabel>
                                {!client || !isLinked || changingLink ? (
                                    <div className="rounded-xl border border-dashed border-gray-300 px-3 py-2.5 text-sm text-gray-400">
                                        {client ? "Link a Recruitly company first" : "Select a client first"}
                                    </div>
                                ) : loadingJobs ? (
                                    <Spinner label="Loading jobs…" />
                                ) : jobsError ? (
                                    <ErrorBox message={jobsError} onRetry={() => loadJobs(client.recruitlyCompanyId)} />
                                ) : jobs.length === 0 ? (
                                    <div className="rounded-xl border border-dashed border-gray-300 px-3 py-2.5 text-sm text-gray-500">
                                        This Recruitly company has no jobs
                                    </div>
                                ) : (
                                    <SearchableSelect
                                        value={jobId}
                                        onChange={selectJob}
                                        options={jobOptions}
                                        placeholder={`Select a job (${jobs.length})`}
                                        emptyText="No job found"
                                    />
                                )}
                            </div>
                        </div>
                    )}

                    {notice ? (
                        <div
                            role="status"
                            className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-green-200 bg-green-50 px-4 py-2.5 text-sm text-green-800"
                        >
                            <span>{notice}</span>
                            <button
                                type="button"
                                onClick={() => setNotice("")}
                                aria-label="Dismiss message"
                                className="rounded-md px-1.5 text-lg leading-none text-green-700 hover:bg-green-100"
                            >
                                ×
                            </button>
                        </div>
                    ) : null}
                    {linkError ? (
                        <div className="mt-4">
                            <ErrorBox message={linkError} />
                        </div>
                    ) : null}
                </section>

                {/* ---------------- Portal job (step 4) ---------------- */}
                {job ? (
                    <section className="rounded-2xl border border-gray-200 bg-white p-5">
                        <div className="mb-3">
                            <FieldLabel step={4} done={Boolean(portalJobs.linked)}>
                                Portal job
                            </FieldLabel>
                        </div>
                        <PortalJobPicker
                            key={jobId}
                            state={portalJobs}
                            choice={portalChoice}
                            onChoose={(value) => {
                                setPortalChoice(value);
                                setJobLinkError("");
                            }}
                            onRetry={() => loadPortalJobs(jobId)}
                            onLink={() => setConfirm({ kind: "jobLink" })}
                            linking={linkingJob}
                            linkError={jobLinkError}
                            changing={changingJob}
                            onChange={() => {
                                setChangingJob(true);
                                setPortalChoice("");
                                setJobLinkError("");
                            }}
                            onCancelChange={() => {
                                setChangingJob(false);
                                setPortalChoice("");
                                setJobLinkError("");
                            }}
                            onUnlink={() => setConfirm({ kind: "jobUnlink" })}
                        />
                    </section>
                ) : null}

                {/* ---------------- Candidates (after the portal job is linked) ---------------- */}
                {job && (portalJobs.linked || autoCreateJob) && !changingJob ? (
                    <section className="rounded-2xl border border-gray-200 bg-white p-5">
                        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                            <div>
                                <h2 className="text-base font-semibold text-gray-900">Candidates</h2>
                                <p className="text-sm text-gray-500">
                                    {job.reference} – {job.title}
                                    {job.statusName ? ` · ${job.statusName}` : ""}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => reloadJob({ fresh: true })}
                                disabled={loadingPipeline}
                                className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                            >
                                Reload from Recruitly
                            </button>
                        </div>

                        <ErrorBox message={pipelineError} onRetry={() => reloadJob()} />
                        <div ref={runPanelRef} className="scroll-mt-28">
                        <RunPanel
                            run={run}
                            stopping={stoppingRun}
                            onStop={askStopRun}
                            onCarryOn={carryOnRun}
                            onRetryFailed={retryFailed}
                            onShowResult={() => showRunResult(run)}
                        />
                        </div>
                        {loadingPipeline ? <Spinner label="Loading candidates from Recruitly…" /> : null}

                        {pipeline ? (
                            <div className="space-y-4">
                                <div className="flex flex-wrap gap-2 text-xs">
                                    <span className="rounded-full bg-green-50 px-3 py-1 font-medium text-green-700 ring-1 ring-green-200">
                                        {pipeline.summary.show} can be imported
                                    </span>
                                    <span className="rounded-full bg-gray-100 px-3 py-1 text-gray-600">
                                        {pipeline.summary.hide} not shown yet
                                    </span>
                                    {pipeline.summary.remove ? (
                                        <span className="rounded-full bg-amber-50 px-3 py-1 text-amber-700 ring-1 ring-amber-200">
                                            {pipeline.summary.remove} placement ended
                                        </span>
                                    ) : null}
                                    {pipeline.rejectedHidden ? (
                                        <span className="rounded-full bg-gray-100 px-3 py-1 text-gray-600">
                                            {pipeline.rejectedHidden} rejected (left out)
                                        </span>
                                    ) : null}
                                </div>

                                {pipeline.summary.show > 0 ? (
                                    <div className="flex flex-wrap items-center gap-2 text-xs">
                                        <span className="text-gray-500">Show:</span>
                                        {[
                                            ["", `All (${entries.length})`, "bg-white text-gray-700 ring-gray-300"],
                                            ["imported", `Imported (${statusCount.imported})`, "bg-green-50 text-green-800 ring-green-200"],
                                            ["review", `Needs review (${statusCount.review})`, "bg-amber-50 text-amber-800 ring-amber-200"],
                                            ["notImported", `Not imported (${statusCount.notImported})`, "bg-gray-50 text-gray-700 ring-gray-200"],
                                        ].map(([key, label, style]) => (
                                            <button
                                                key={key || "all"}
                                                type="button"
                                                onClick={() => {
                                                    setStatusFilter(key);
                                                    setSelected([]);
                                                }}
                                                aria-pressed={statusFilter === key}
                                                className={cls(
                                                    "rounded-full px-3 py-1 font-medium ring-1 transition",
                                                    style,
                                                    statusFilter === key ? "ring-2 ring-red-700" : "opacity-80 hover:opacity-100"
                                                )}
                                            >
                                                {label}
                                            </button>
                                        ))}
                                    </div>
                                ) : null}

                                {!pipeline.complete || pipeline.placementsComplete === false ? (
                                    <ErrorBox
                                        message="Recruitly did not send the full list. Reload before importing."
                                        onRetry={() => reloadJob()}
                                    />
                                ) : null}

                                {entries.length === 0 ? (
                                    <div className="rounded-xl border border-dashed border-gray-300 px-4 py-8 text-center text-sm text-gray-500">
                                        No candidates on this job yet.
                                    </div>
                                ) : (
                                    <div className="overflow-x-auto rounded-xl border border-gray-200">
                                        <table className="min-w-full text-sm">
                                            <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
                                                <tr>
                                                    <th className="w-10 px-4 py-3">
                                                        <input
                                                            ref={selectAllRef}
                                                            type="checkbox"
                                                            aria-label="Select all"
                                                            className="h-4 w-4 accent-red-700"
                                                            checked={allSelected}
                                                            disabled={importable.length === 0}
                                                            onChange={toggleAll}
                                                        />
                                                    </th>
                                                    <th className="px-3 py-3 font-semibold">Candidate</th>
                                                    <th className="px-3 py-3 font-semibold">Recruitly stage</th>
                                                    <th className="px-3 py-3 font-semibold">Portal stage</th>
                                                    <th className="px-3 py-3 font-semibold">Status</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {shownEntries.map((e) => {
                                                    const canImport = e.action === "show";
                                                    const status = canImport ? statusOf(e) : "";
                                                    const review = status === "review" ? reviewById.get(String(e.candidateId)) : null;
                                                    const isSelected = selected.includes(e.pipelineId);
                                                    const note = e.reason || e.placementStatus || "";
                                                    return (
                                                        <tr
                                                            key={e.pipelineId}
                                                            onClick={() => canImport && toggle(e.pipelineId)}
                                                            className={cls(
                                                                "border-t border-gray-100 transition",
                                                                canImport ? "cursor-pointer hover:bg-gray-50" : "bg-gray-50/70",
                                                                isSelected ? "bg-red-50/60 hover:bg-red-50" : ""
                                                            )}
                                                        >
                                                            <td className="px-4 py-3" onClick={(ev) => ev.stopPropagation()}>
                                                                <input
                                                                    type="checkbox"
                                                                    aria-label={`Select ${e.candidateName}`}
                                                                    className="h-4 w-4 accent-red-700"
                                                                    checked={isSelected}
                                                                    disabled={!canImport}
                                                                    onChange={() => toggle(e.pipelineId)}
                                                                />
                                                            </td>
                                                            <td className="px-3 py-3">
                                                                <div className={cls("font-medium", canImport ? "text-gray-900" : "text-gray-500")}>
                                                                    {e.candidateName || "—"}
                                                                </div>
                                                                {note ? (
                                                                    <div className={cls("text-xs", canImport ? "text-gray-500" : "text-gray-400")}>
                                                                        {note}
                                                                    </div>
                                                                ) : null}
                                                            </td>
                                                            <td className={cls("px-3 py-3", canImport ? "text-gray-700" : "text-gray-400")}>
                                                                {STATUS_LABEL[e.status] || e.status}
                                                                {e.stage ? <span className="text-gray-400"> / </span> : null}
                                                                {e.stage || ""}
                                                            </td>
                                                            <td className="px-3 py-3">
                                                                {e.portalStage ? (
                                                                    <span
                                                                        className={cls(
                                                                            "inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1",
                                                                            STAGE_STYLE[e.portalStage] || "bg-gray-50 text-gray-700 ring-gray-200"
                                                                        )}
                                                                    >
                                                                        {STAGE_LABEL[e.portalStage] || e.portalStage}
                                                                    </span>
                                                                ) : (
                                                                    <span className="text-xs text-gray-400">Not shown yet</span>
                                                                )}
                                                            </td>
                                                            <td className="px-3 py-3" onClick={(ev) => ev.stopPropagation()}>
                                                                {status === "imported" ? (
                                                                    <span className="inline-flex rounded-full bg-green-50 px-2.5 py-0.5 text-xs font-medium text-green-800 ring-1 ring-green-200">
                                                                        Imported
                                                                    </span>
                                                                ) : status === "review" ? (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setReviewRow(review)}
                                                                        title={review?.reason || "Decide on this candidate"}
                                                                        className="inline-flex rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-amber-300 hover:bg-amber-100"
                                                                    >
                                                                        Needs review
                                                                    </button>
                                                                ) : status === "notImported" ? (
                                                                    <span className="text-xs text-gray-400">Not imported</span>
                                                                ) : null}
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                )}

                                {importable.length > 0 ? (
                                    <div className="sticky bottom-0 z-20 -mx-5 -mb-5 flex flex-wrap items-center justify-between gap-3 rounded-b-2xl border-t border-gray-200 bg-white/95 px-5 py-3 backdrop-blur">
                                        <div className="text-sm text-gray-700">
                                            <span className="font-semibold text-gray-900">{selected.length}</span> of {importable.length} selected
                                            {selected.length > 0 ? (
                                                <button
                                                    type="button"
                                                    onClick={() => setSelected([])}
                                                    className="ml-3 text-xs font-medium text-gray-500 underline hover:text-gray-700"
                                                >
                                                    Clear
                                                </button>
                                            ) : null}
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className="hidden text-xs text-gray-500 sm:inline">
                                                Existing portal candidates are updated, never duplicated.
                                            </span>
                                            <button
                                                type="button"
                                                disabled={selected.length === 0 || importing || runActive}
                                                title={runActive ? "An import for this job is running; wait for it to finish or stop it." : undefined}
                                                onClick={() => setConfirm({ kind: "import" })}
                                                className="rounded-lg bg-red-700 px-5 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-500"
                                            >
                                                {runActive ? "Import running…" : "Import selected"}
                                            </button>
                                        </div>
                                    </div>
                                ) : null}
                            </div>
                        ) : null}
                    </section>
                ) : null}

            </div>

            {/* ---------------- Confirm dialogs ---------------- */}
            {confirm?.kind === "link" && client ? (
                <Modal title="Link Recruitly company" onClose={() => setConfirm(null)} busy={savingLink}>
                    <p className="text-sm text-gray-700">
                        Link <span className="font-semibold">{client.companyName}</span> to the Recruitly company{" "}
                        <span className="font-semibold">{pendingCompany?.name}</span>?
                    </p>
                    <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-gray-600">
                        <li>Staff will see this company&apos;s Recruitly jobs when importing for this client.</li>
                        <li>Saved in the portal only; nothing changes in Recruitly.</li>
                        <li>You can change or remove the link later.</li>
                    </ul>
                    <div className="mt-5 flex justify-end gap-2">
                        <button
                            type="button"
                            disabled={savingLink}
                            onClick={() => setConfirm(null)}
                            className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            disabled={savingLink}
                            onClick={() => saveLink(confirm.companyId)}
                            className="rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-60"
                        >
                            {savingLink ? "Linking…" : "Link company"}
                        </button>
                    </div>
                </Modal>
            ) : null}

            {confirm?.kind === "jobUnlink" && job && portalJobs.linked ? (
                <Modal title="Remove portal job link" onClose={() => setConfirm(null)} busy={linkingJob}>
                    <p className="text-sm text-gray-700">
                        Remove the link between the Recruitly job{" "}
                        <span className="font-semibold">
                            {job.reference} – {job.title}
                        </span>{" "}
                        and the portal job{" "}
                        <span className="font-semibold">
                            {portalJobs.linked.referenceNo ? `${portalJobs.linked.referenceNo} – ` : ""}
                            {portalJobs.linked.title}
                        </span>
                        ?
                    </p>
                    <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-gray-600">
                        <li>The portal job and the candidates already imported onto it stay as they are.</li>
                        <li>Before the next import of this Recruitly job you choose the portal job again.</li>
                        <li>Saved in the portal only; nothing changes in Recruitly.</li>
                    </ul>
                    <div className="mt-5 flex justify-end gap-2">
                        <button
                            type="button"
                            disabled={linkingJob}
                            onClick={() => setConfirm(null)}
                            className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            disabled={linkingJob}
                            onClick={unlinkPortalJob}
                            className="rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-60"
                        >
                            {linkingJob ? "Removing…" : "Remove link"}
                        </button>
                    </div>
                </Modal>
            ) : null}

            {confirm?.kind === "jobLink" && job ? (
                <Modal
                    title={portalChoice === "new" ? "Create portal job" : "Link portal job"}
                    onClose={() => setConfirm(null)}
                    busy={linkingJob}
                >
                    <p className="text-sm text-gray-700">
                        {portalChoice === "new" ? "Create a new portal job for " : "Link "}
                        <span className="font-semibold">{client?.companyName}</span>
                        {portalChoice === "new" ? " from the Recruitly job " : "'s portal job "}
                        {portalChoice === "new" ? (
                            <span className="font-semibold">
                                {job.reference} – {job.title}
                            </span>
                        ) : (
                            <>
                                <span className="font-semibold">
                                    {chosenPortalJob?.referenceNo ? `${chosenPortalJob.referenceNo} – ` : ""}
                                    {chosenPortalJob?.title}
                                </span>{" "}
                                to the Recruitly job{" "}
                                <span className="font-semibold">
                                    {job.reference} – {job.title}
                                </span>
                            </>
                        )}
                        ?
                    </p>
                    <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-gray-600">
                        {portalChoice === "new" ? (
                            <li>The new job gets the Recruitly title and reference; no candidates yet.</li>
                        ) : (
                            <li>Everything on the portal job stays (title, candidates, offer letters, chats).</li>
                        )}
                        {changingJob && portalJobs.linked ? (
                            <li>
                                {portalJobs.linked.referenceNo || portalJobs.linked.title} is no longer linked. Candidates
                                already imported stay there; they are not moved.
                            </li>
                        ) : null}
                        <li>Every import of this Recruitly job will go to this portal job.</li>
                        <li>Saved in the portal only; nothing changes in Recruitly.</li>
                    </ul>
                    <div className="mt-5 flex justify-end gap-2">
                        <button
                            type="button"
                            disabled={linkingJob}
                            onClick={() => setConfirm(null)}
                            className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            disabled={linkingJob}
                            onClick={linkPortalJob}
                            className="rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-60"
                        >
                            {linkingJob ? "Saving…" : portalChoice === "new" ? "Create portal job" : "Link portal job"}
                        </button>
                    </div>
                </Modal>
            ) : null}

            {confirm?.kind === "import" && job ? (
                <Modal title="Import candidates" onClose={() => setConfirm(null)} busy={importing}>
                    <p className="text-sm text-gray-700">
                        Import <span className="font-semibold">{selected.length}</span>{" "}
                        {selected.length === 1 ? "candidate" : "candidates"} from{" "}
                        <span className="font-semibold">
                            {job.reference} – {job.title}
                        </span>{" "}
                        into the portal?
                    </p>
                    {portalJobs.linked ? (
                        <p className="mt-2 text-sm text-gray-700">
                            Portal job:{" "}
                            <span className="font-semibold">
                                {portalJobs.linked.referenceNo ? `${portalJobs.linked.referenceNo} – ` : ""}
                                {portalJobs.linked.title}
                            </span>
                        </p>
                    ) : autoCreateJob ? (
                        <p className="mt-2 text-sm text-gray-700">
                            Portal job: <span className="font-semibold">a new portal job for {client?.companyName}</span>
                        </p>
                    ) : null}
                    <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-gray-600">
                        <li>Candidates already in the portal are updated, never added twice.</li>
                        <li>If a match is uncertain, the candidate is not imported and is listed for review.</li>
                        <li>Nothing changes in Recruitly.</li>
                    </ul>
                    {selected.length > LARGE_IMPORT ? (
                        <p className="mt-3 rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">
                            Large imports take time: about 8 candidates a minute (around an hour for 500). You don&apos;t need to
                            wait here – the import keeps going even if you close this page or your laptop. Come back to this job
                            any time to see the progress and the result.
                        </p>
                    ) : null}
                    <div className="mt-5 flex justify-end gap-2">
                        <button
                            type="button"
                            disabled={importing}
                            onClick={() => setConfirm(null)}
                            className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            disabled={importing}
                            onClick={runImport}
                            className="rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-60"
                        >
                            {importing ? "Starting…" : "Import"}
                        </button>
                    </div>
                </Modal>
            ) : null}

            {reviewRow ? (
                <Modal
                    title="Needs review"
                    wide
                    busy={Boolean(resolvingId)}
                    onClose={() => {
                        if (resolvingRef.current) return;
                        setReviewRow(null);
                    }}
                >
                    <div className="text-sm text-gray-700">
                        <div className="font-medium text-gray-900">
                            {reviewRow.name || "Candidate"}
                            {reviewRow.reference ? <span className="text-gray-500"> · {reviewRow.reference}</span> : null}
                        </div>
                        <p className="mt-1 text-amber-800">{reviewRow.reason || "The portal was not sure whether this is a new person."}</p>
                        {(reviewRow.possibleMatches || []).length ? (
                            <CompareMatches row={reviewRow} jobRef={run?.job?.referenceNo || "this job"} />
                        ) : null}
                        {reviewRow.resolveError ? <p className="mt-2 text-xs text-red-700">{reviewRow.resolveError}</p> : null}
                        {/* Same as the import result: the two buttons only for a name-only
                            match. Email, phone, CA number or Recruitly ID clashes need the
                            record corrected first (in Recruitly or the portal). */}
                        {reviewRow.nameOnly ? (
                            <ReviewActions
                                key={reviewRow.candidateId}
                                row={reviewRow}
                                busy={Boolean(resolvingId)}
                                working={resolvingId === reviewRow.candidateId}
                                onResolve={(choice) => resolveFromList(reviewRow.candidateId, choice)}
                            />
                        ) : (
                            <p className="mt-3 rounded-lg bg-gray-50 p-3 text-xs text-gray-600">
                                This can&apos;t be decided here: the details clash with another record. Check the portal candidate
                                above, correct the email, phone or CA number in Recruitly or the portal so they match, then import
                                this candidate again.
                            </p>
                        )}
                    </div>
                    <div className="mt-5 flex justify-end">
                        <button
                            type="button"
                            disabled={Boolean(resolvingId)}
                            onClick={() => setReviewRow(null)}
                            className="rounded-lg border border-gray-200 bg-white px-5 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                            Close
                        </button>
                    </div>
                </Modal>
            ) : null}

            {confirm?.kind === "result" ? (
                <Modal
                    title={importError ? "Import failed" : "Import result"}
                    wide
                    onClose={() => {
                        // Not while review rows are being linked / undone.
                        if (resolvingRef.current) return;
                        setConfirm(null);
                        setImportResult(null);
                        setImportError("");
                    }}
                >
                    {importError ? <ErrorBox message={importError} /> : null}
                    {importResult ? (
                        <ImportResult
                            result={importResult}
                            onResolve={resolveReview}
                            onBulkLink={bulkLink}
                            onUndo={undoAutoLink}
                            resolvingId={resolvingId}
                            bulkProgress={bulkProgress}
                        />
                    ) : null}
                    <div className="mt-5 flex justify-end gap-3">
                        {importError ? (
                            // A failed run: carry on with the candidates it had not reached
                            // (re-importing ones already done is safe: they come back "updated").
                            run?.remainingIds?.length && !runActive ? (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setImportResult(null);
                                        setImportError("");
                                        carryOnRun();
                                    }}
                                    className="rounded-lg border border-red-700 px-5 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
                                >
                                    Import the remaining {run.remainingIds.length}
                                </button>
                            ) : null
                        ) : null}
                        <button
                            type="button"
                            autoFocus
                            onClick={() => {
                                setConfirm(null);
                                setImportResult(null);
                                setImportError("");
                            }}
                            className="rounded-lg bg-red-700 px-5 py-2 text-sm font-medium text-white hover:bg-red-800"
                        >
                            Close
                        </button>
                    </div>
                </Modal>
            ) : null}

            {confirm?.kind === "stopRun" && run ? (
                <Modal title="Stop this import?" onClose={() => setConfirm(null)} busy={stoppingRun}>
                    <p className="text-sm text-gray-700">
                        The import has done <span className="font-semibold">{run.position}</span> of{" "}
                        <span className="font-semibold">{run.total}</span> candidates.
                    </p>
                    <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-gray-600">
                        <li>It stops after the candidates it is working on now.</li>
                        <li>Candidates already imported stay imported.</li>
                        <li>You can import the rest later.</li>
                    </ul>
                    <div className="mt-5 flex justify-end gap-2">
                        <button
                            type="button"
                            autoFocus
                            disabled={stoppingRun}
                            onClick={() => setConfirm(null)}
                            className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                            Keep importing
                        </button>
                        <button
                            type="button"
                            disabled={stoppingRun}
                            onClick={stopRunNow}
                            className="rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-60"
                        >
                            {stoppingRun ? "Stopping…" : "Stop import"}
                        </button>
                    </div>
                </Modal>
            ) : null}

            {confirm?.kind === "unlink" && client ? (
                <Modal title="Remove link" onClose={() => setConfirm(null)} busy={savingLink}>
                    <p className="text-sm text-gray-700">
                        Remove the link between <span className="font-semibold">{client.companyName}</span> and{" "}
                        <span className="font-semibold">{linkedCompany?.name || "its Recruitly company"}</span>?
                    </p>
                    <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-gray-600">
                        <li>Candidates and jobs already in the portal are not changed.</li>
                        <li>Nothing changes in Recruitly.</li>
                        <li>You can link the client again at any time.</li>
                    </ul>
                    <div className="mt-5 flex justify-end gap-2">
                        <button
                            type="button"
                            disabled={savingLink}
                            onClick={() => setConfirm(null)}
                            className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                            Keep link
                        </button>
                        <button
                            type="button"
                            disabled={savingLink}
                            onClick={() => saveLink(null)}
                            className="rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-60"
                        >
                            {savingLink ? "Removing…" : "Remove link"}
                        </button>
                    </div>
                </Modal>
            ) : null}
        </>
    );
}
