// R3: some candidates' photos are saved in Recruitly as a PDF (e.g. a scanned
// passport photo). A browser can't show a PDF as a picture, so the import turns
// page 1 into a JPEG before storing it. Server only.
//
// pdfjs-dist renders the page (the same PDF reader browsers use; scripts in the
// PDF are never run) onto a @napi-rs/canvas canvas (prebuilt, no system
// libraries needed).

const MAX_SIDE_PX = 1200;
const MAX_PAGE_PX = 10000; // refuse absurd page sizes
const JPEG_QUALITY = 88;

export function isPdf(file, buffer) {
    const ext = String(file?.extension || String(file?.name || "").split(".").pop() || "")
        .replace(/^\./, "")
        .toLowerCase();
    if (ext === "pdf" || String(file?.contentType || "").toLowerCase().startsWith("application/pdf")) return true;
    // The bytes say so, whatever the name.
    return Boolean(buffer && buffer.length > 4 && buffer.subarray(0, 5).toString("latin1") === "%PDF-");
}

// "photo.pdf" → "photo.jpg"
export function jpegName(name) {
    const base = String(name || "Photo").replace(/\.pdf$/i, "");
    return `${base || "Photo"}.jpg`;
}

export async function pdfFirstPageToJpeg(buffer) {
    const [{ getDocument }, { createCanvas }] = await Promise.all([
        import("pdfjs-dist/legacy/build/pdf.mjs"),
        import("@napi-rs/canvas"),
    ]);
    const task = getDocument({
        data: new Uint8Array(buffer),
        isEvalSupported: false,
        disableFontFace: true,
        useSystemFonts: false,
        verbosity: 0,
    });
    try {
        const doc = await task.promise;
        const page = await doc.getPage(1);
        const base = page.getViewport({ scale: 1 });
        const longest = Math.max(base.width, base.height);
        if (!(longest > 0) || longest > MAX_PAGE_PX) throw new Error("page size not usable");
        const viewport = page.getViewport({ scale: Math.min(4, MAX_SIDE_PX / longest) });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const context = canvas.getContext("2d");
        context.fillStyle = "#ffffff"; // PDFs have no background; JPEG has no transparency
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: context, viewport }).promise;
        return await canvas.encode("jpeg", JPEG_QUALITY);
    } finally {
        await task.destroy();
    }
}
