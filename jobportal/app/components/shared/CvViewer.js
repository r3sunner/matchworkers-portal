"use client";

// The portal's own CV viewer (in place of the browser's PDF preview).
//
// Why: in the browser's PDF preview a link inside the CV (e.g. "Watch
// Candidate Interview") opens inside the small preview box. Here the portal
// draws the pages itself with PDF.js, so every web link in the CV opens in a
// new tab and the CV stays open. Its look follows Chrome's PDF viewer, so
// staff see what they are used to.
//
// src: the portal file link (fileLink(...)). The portal checks the login and
// sends the browser to storage with a short-lived link. If the browser may not
// read storage from the page (no CORS setting on the bucket), the viewer loads
// the same file again through the portal (&stream=1), which is slower but needs
// no setting.
//
// title: shown in the toolbar and used as the download name.
// onLoad(): the first page is on screen. onError(err): the CV can't be shown.

import { useCallback, useEffect, useRef, useState } from "react";
import { linkBox, safeLinkUrl, streamLink } from "@/lib/cvViewerLinks";

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const THUMB_WIDTH = 110;
const PAGE_GAP = 16;

let pdfjsPromise = null;

function loadPdfjs() {
    if (!pdfjsPromise) {
        pdfjsPromise = import("pdfjs-dist").then((pdfjs) => {
            if (!pdfjs.GlobalWorkerOptions.workerPort) {
                pdfjs.GlobalWorkerOptions.workerPort = new Worker(
                    new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url),
                    { type: "module" }
                );
            }
            return pdfjs;
        });
        pdfjsPromise.catch(() => {
            pdfjsPromise = null;
        });
    }
    return pdfjsPromise;
}

async function openDocument(pdfjs, src) {
    try {
        return await pdfjs.getDocument({ url: src }).promise;
    } catch (firstError) {
        if (firstError?.name === "PasswordException") throw firstError;
        // Storage refused the page's read (no CORS setting): go through the portal.
        return await pdfjs.getDocument({ url: streamLink(src) }).promise;
    }
}

function Icon({ d, size = 20 }) {
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={d} />
        </svg>
    );
}

const ICONS = {
    menu: "M4 6h16M4 12h16M4 18h16",
    minus: "M5 12h14",
    plus: "M12 5v14M5 12h14",
    fitPage: "M7 3h10a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM12 7v10M9.5 9.5 12 7l2.5 2.5M9.5 14.5 12 17l2.5-2.5",
    fitWidth: "M3 7v10M21 7v10M7 12h10M9.5 9.5 7 12l2.5 2.5M14.5 9.5 17 12l-2.5 2.5",
    rotate: "M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4",
    download: "M12 4v11M7 10l5 5 5-5M5 20h14",
    print: "M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5a1 1 0 0 1-1 1h-2M7 14h10v6H7z",
};

function ToolButton({ label, icon, onClick, disabled = false, pressed }) {
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            aria-label={label}
            title={label}
            aria-pressed={pressed}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#e8eaed] hover:bg-white/10 disabled:opacity-40 disabled:hover:bg-transparent"
        >
            <Icon d={ICONS[icon]} />
        </button>
    );
}

function Divider() {
    return <span className="mx-1 hidden h-5 w-px bg-white/25 sm:block" aria-hidden="true" />;
}

function PdfPage({ doc, pageNumber, scale, rotation, onRendered }) {
    const canvasRef = useRef(null);
    const [size, setSize] = useState(null);
    const [links, setLinks] = useState([]);

    useEffect(() => {
        let cancelled = false;
        let task = null;

        (async () => {
            const page = await doc.getPage(pageNumber);
            if (cancelled) return;
            const viewport = page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 });
            const ratio = window.devicePixelRatio || 1;
            const canvas = canvasRef.current;
            if (!canvas) return;
            canvas.width = Math.floor(viewport.width * ratio);
            canvas.height = Math.floor(viewport.height * ratio);
            setSize({ width: viewport.width, height: viewport.height });

            task = page.render({
                canvas,
                viewport,
                transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
            });
            await task.promise;
            if (cancelled) return;

            const annotations = await page.getAnnotations();
            if (cancelled) return;
            setLinks(
                annotations
                    .filter((item) => item.subtype === "Link")
                    .map((item, index) => ({ key: index, href: safeLinkUrl(item.url), box: linkBox(item.rect, viewport.transform) }))
                    .filter((item) => item.href)
            );
            onRendered?.(pageNumber);
        })().catch((err) => {
            if (!cancelled && err?.name !== "RenderingCancelledException") onRendered?.(pageNumber, err);
        });

        return () => {
            cancelled = true;
            task?.cancel();
        };
    }, [doc, pageNumber, scale, rotation, onRendered]);

    return (
        <div
            data-page={pageNumber}
            className="relative shrink-0 bg-white shadow-[0_1px_4px_rgba(0,0,0,0.5)]"
            style={size ? { width: size.width, height: size.height } : { width: 600, height: 800 }}
        >
            <canvas
                ref={canvasRef}
                className="block"
                style={size ? { width: size.width, height: size.height } : undefined}
            />
            {links.map((link) => (
                <a
                    key={link.key}
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={link.href}
                    aria-label={`Open link in a new tab: ${link.href}`}
                    className="absolute block"
                    style={link.box}
                />
            ))}
        </div>
    );
}

function Thumbnail({ doc, pageNumber, rotation, active, onPick }) {
    const canvasRef = useRef(null);

    useEffect(() => {
        let cancelled = false;
        let task = null;

        (async () => {
            const page = await doc.getPage(pageNumber);
            if (cancelled || !canvasRef.current) return;
            const turn = (page.rotate + rotation) % 360;
            const base = page.getViewport({ scale: 1, rotation: turn });
            const viewport = page.getViewport({ scale: THUMB_WIDTH / base.width, rotation: turn });
            const canvas = canvasRef.current;
            canvas.width = Math.floor(viewport.width);
            canvas.height = Math.floor(viewport.height);
            task = page.render({ canvas, viewport });
            await task.promise;
        })().catch(() => {});

        return () => {
            cancelled = true;
            task?.cancel();
        };
    }, [doc, pageNumber, rotation]);

    return (
        <button
            type="button"
            onClick={() => onPick(pageNumber)}
            aria-label={`Go to page ${pageNumber}`}
            aria-current={active ? "page" : undefined}
            className="flex flex-col items-center gap-2 text-xs text-[#e8eaed]"
        >
            <span className={`block rounded-[3px] p-[3px] ${active ? "bg-[#8ab4f8]" : "bg-transparent"}`}>
                <canvas ref={canvasRef} className="block bg-white" style={{ width: THUMB_WIDTH }} />
            </span>
            <span>{pageNumber}</span>
        </button>
    );
}

function downloadName(title) {
    const clean = String(title || "CV").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() || "CV";
    return /\.pdf$/i.test(clean) ? clean : `${clean}.pdf`;
}

export default function CvViewer({ src, title = "", onLoad, onError, className = "" }) {
    // The open PDF and its view (zoom, fit, turn) belong to one src / one PDF:
    // a new src shows nothing until its own PDF is open.
    const [loaded, setLoaded] = useState({ src: null, doc: null });
    const doc = loaded.src === src ? loaded.doc : null;
    const [view, setView] = useState({ doc: null, scale: null, fit: "page", rotation: 0 });
    const ownView = doc && view.doc === doc ? view : { doc, scale: null, fit: "page", rotation: 0 };
    const { scale, fit, rotation } = ownView;
    const [current, setCurrent] = useState(1);
    const [showThumbs, setShowThumbs] = useState(true);
    const [busy, setBusy] = useState(false);
    const pagesRef = useRef(null);
    const loadedRef = useRef({ doc: null });
    const callbacks = useRef({ onLoad, onError });

    useEffect(() => {
        callbacks.current = { onLoad, onError };
    }, [onLoad, onError]);

    // Load the PDF.
    useEffect(() => {
        if (!src) return undefined;
        let cancelled = false;
        let opened = null;

        (async () => {
            const pdfjs = await loadPdfjs();
            opened = await openDocument(pdfjs, src);
            if (cancelled) {
                opened.destroy();
                return;
            }
            setLoaded({ src, doc: opened });
        })().catch((err) => {
            if (!cancelled) callbacks.current.onError?.(err);
        });

        return () => {
            cancelled = true;
            opened?.destroy();
        };
    }, [src]);

    // The zoom that fits page 1 to the width (or the whole page) of the box.
    const fitScale = useCallback(async (mode, turn) => {
        const page = await doc.getPage(1);
        const base = page.getViewport({ scale: 1, rotation: (page.rotate + turn) % 360 });
        const box = pagesRef.current;
        const width = Math.max(240, (box?.clientWidth || 800) - 2 * PAGE_GAP);
        const height = Math.max(240, (box?.clientHeight || 600) - 2 * PAGE_GAP);
        const byWidth = width / base.width;
        const value = mode === "page" ? Math.min(byWidth, height / base.height) : byWidth;
        return Math.min(3, Math.max(0.25, value));
    }, [doc]);

    // Start at "fit to page", as Chrome's viewer does.
    useEffect(() => {
        if (!doc || scale) return;
        let cancelled = false;
        fitScale("page", 0).then((value) => {
            if (!cancelled) setView({ doc, scale: value, fit: "page", rotation: 0 });
        });
        return () => {
            cancelled = true;
        };
    }, [doc, scale, fitScale]);

    // onLoad / onError once per PDF, when its first page is drawn (or fails).
    const handleRendered = useCallback((pageNumber, err) => {
        if (pageNumber !== 1 || !doc || loadedRef.current.doc === doc) return;
        loadedRef.current = { doc };
        if (err) callbacks.current.onError?.(err);
        else callbacks.current.onLoad?.();
    }, [doc]);

    // Page counter and thumbnail frame follow the scroll.
    const handleScroll = useCallback(() => {
        const box = pagesRef.current;
        if (!box) return;
        const line = box.getBoundingClientRect().top + box.clientHeight / 3;
        let page = 1;
        box.querySelectorAll("[data-page]").forEach((el) => {
            if (el.getBoundingClientRect().top <= line) page = Number(el.dataset.page);
        });
        setCurrent(page);
    }, []);

    const goToPage = useCallback((pageNumber) => {
        const el = pagesRef.current?.querySelector(`[data-page="${pageNumber}"]`);
        el?.scrollIntoView({ behavior: "smooth", block: "start" });
        setCurrent(pageNumber);
    }, []);

    const zoom = (direction) => {
        if (!doc || !scale) return;
        const next = direction > 0
            ? ZOOM_STEPS.find((step) => step > scale + 0.001) || scale
            : [...ZOOM_STEPS].reverse().find((step) => step < scale - 0.001) || scale;
        setView({ doc, scale: next, fit: null, rotation });
    };

    // Chrome's button switches between "fit to page" and "fit to width".
    const toggleFit = async () => {
        if (!doc) return;
        const mode = fit === "page" ? "width" : "page";
        setView({ doc, scale: await fitScale(mode, rotation), fit: mode, rotation });
    };

    const rotate = async () => {
        if (!doc) return;
        const turn = (rotation + 270) % 360; // anticlockwise, as in Chrome
        const value = fit ? await fitScale(fit, turn) : scale;
        setView({ doc, scale: value, fit, rotation: turn });
    };

    // Download and print use the PDF already loaded: no second download.
    const withPdfBlob = async (handle) => {
        if (!doc || busy) return;
        setBusy(true);
        try {
            const data = await doc.getData();
            const url = URL.createObjectURL(new Blob([data], { type: "application/pdf" }));
            handle(url);
        } finally {
            setBusy(false);
        }
    };

    const download = () => withPdfBlob((url) => {
        const a = document.createElement("a");
        a.href = url;
        a.download = downloadName(title);
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    });

    const print = () => withPdfBlob((url) => {
        const frame = document.createElement("iframe");
        frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
        frame.src = url;
        frame.onload = () => {
            frame.contentWindow?.focus();
            frame.contentWindow?.print();
        };
        document.body.appendChild(frame);
        setTimeout(() => {
            frame.remove();
            URL.revokeObjectURL(url);
        }, 120000);
    });

    const pageCount = doc?.numPages || 0;
    const pageNumbers = Array.from({ length: pageCount }, (_, i) => i + 1);

    return (
        <div className={`flex h-full flex-col bg-[#282828] text-[#e8eaed] ${className}`}>
            <div className="flex h-14 shrink-0 items-center gap-2 bg-[#323639] px-2 text-sm shadow-[0_1px_3px_rgba(0,0,0,0.4)]">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                    <ToolButton
                        label={showThumbs ? "Hide page thumbnails" : "Show page thumbnails"}
                        icon="menu"
                        onClick={() => setShowThumbs((value) => !value)}
                        pressed={showThumbs}
                    />
                    <span className="min-w-0 truncate text-[15px] font-medium">{title}</span>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                    <span className="flex items-center gap-2 whitespace-nowrap">
                        <span className="min-w-[2rem] rounded-sm bg-[#191b1c] px-2 py-1 text-center">{pageCount ? current : "–"}</span>
                        <span>/</span>
                        <span>{pageCount || "–"}</span>
                    </span>
                    <Divider />
                    <ToolButton label="Zoom out" icon="minus" onClick={() => zoom(-1)} disabled={!scale} />
                    <span className="min-w-[3.5rem] rounded-sm bg-[#191b1c] px-2 py-1 text-center">
                        {scale ? `${Math.round(scale * 100)}%` : "–"}
                    </span>
                    <ToolButton label="Zoom in" icon="plus" onClick={() => zoom(1)} disabled={!scale} />
                    <Divider />
                    <span className="hidden items-center gap-1 sm:flex">
                        <ToolButton
                            label={fit === "page" ? "Fit to width" : "Fit to page"}
                            icon={fit === "page" ? "fitWidth" : "fitPage"}
                            onClick={toggleFit}
                            disabled={!scale}
                        />
                        <ToolButton label="Rotate anticlockwise" icon="rotate" onClick={rotate} disabled={!scale} />
                    </span>
                </div>

                <div className="flex flex-1 items-center justify-end gap-1">
                    <ToolButton label="Download" icon="download" onClick={download} disabled={!doc || busy} />
                    <ToolButton label="Print" icon="print" onClick={print} disabled={!doc || busy} />
                </div>
            </div>

            <div className="flex min-h-0 flex-1">
                {showThumbs && doc ? (
                    <div className="hidden w-44 shrink-0 flex-col items-center gap-4 overflow-y-auto border-r border-white/20 bg-[#323639] py-4 sm:flex">
                        {pageNumbers.map((n) => (
                            <Thumbnail key={n} doc={doc} pageNumber={n} rotation={rotation} active={n === current} onPick={goToPage} />
                        ))}
                    </div>
                ) : null}

                <div
                    ref={pagesRef}
                    onScroll={handleScroll}
                    className="flex min-w-0 flex-1 flex-col items-center overflow-auto bg-[#282828]"
                    style={{ gap: PAGE_GAP, padding: PAGE_GAP }}
                >
                    {doc && scale
                        ? pageNumbers.map((n) => (
                            <PdfPage key={n} doc={doc} pageNumber={n} scale={scale} rotation={rotation} onRendered={handleRendered} />
                        ))
                        : null}
                </div>
            </div>
        </div>
    );
}
