// R2 / R3: copy a candidate's Full Candidate Profile and Photo from Recruitly
// into the portal's own file storage. Server only.
//
// - Only the two allowed Recruitly categories, by category ID (see recruitly.js);
//   every other category and uncategorised files are never listed or downloaded.
// - Newest file per category. Each file the portal stores is tagged (caption)
//   with the Recruitly file ID, so an unchanged file is never downloaded again.
// - A file the import replaces is deleted only if the import added it; files
//   staff uploaded themselves are never deleted.
// - No photo in Recruitly: nothing is attached and the portal shows its neutral
//   placeholder (R3). No Full Candidate Profile: the candidate is still imported.
// - Photo saved in Recruitly as a PDF: page 1 is stored as a JPEG (browsers
//   can't show a PDF as a picture). A photo that is neither a picture nor a
//   readable PDF is not stored ("unreadable"; the placeholder shows).
import { downloadFile, latestFiles, listCandidateFiles } from "./recruitly.js";
import { strapiDeleteFile, strapiRequest, strapiUploadFile } from "./portalStrapi.js";
import { isPdf, jpegName, pdfFirstPageToJpeg } from "./pdfPhoto.js";

export const RECRUITLY_FILE_TAG = "recruitly-file:";
const MAX_FILE_BYTES = 25 * 1024 * 1024;

const CONTENT_TYPES = {
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
};

export function contentTypeFor(file) {
    const ext = String(file?.extension || String(file?.name || "").split(".").pop() || "")
        .replace(/^\./, "")
        .toLowerCase();
    const listed = String(file?.contentType || "").split(";")[0].trim();
    return CONTENT_TYPES[ext] || (listed && listed !== "application/octet-stream" ? listed : "application/octet-stream");
}

// Pictures every browser can show.
const SHOWABLE_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function storedIsPdf(file) {
    return String(file?.mime || "").toLowerCase() === "application/pdf" || /\.pdf$/i.test(String(file?.ext || file?.name || ""));
}

// What to store for a Recruitly photo: { buffer, filename, contentType, note }
// or { unreadable: note }.
export async function photoToStore(recruitlyFile, buffer, { convert = pdfFirstPageToJpeg } = {}) {
    const filename = recruitlyFile.name || `Photo.${recruitlyFile.extension || "jpg"}`;
    const contentType = contentTypeFor(recruitlyFile);
    if (SHOWABLE_IMAGES.has(contentType) && !isPdf(null, buffer)) return { buffer, filename, contentType, note: "" };
    if (isPdf(recruitlyFile, buffer)) {
        try {
            const jpeg = await convert(buffer);
            return { buffer: jpeg, filename: jpegName(filename), contentType: "image/jpeg", note: "Photo in Recruitly is a PDF; its first page was saved as the picture" };
        } catch (error) {
            return { unreadable: `Photo in Recruitly is a PDF that could not be turned into a picture (${error?.message || "error"}); the portal shows the placeholder` };
        }
    }
    return { unreadable: `Photo in Recruitly is not a picture (${contentType}); the portal shows the placeholder` };
}

export function tagFor(recruitlyFileId) {
    return `${RECRUITLY_FILE_TAG}${recruitlyFileId}`;
}

// Linking the copied files to a candidate (one PUT) runs one candidate at a
// time across the whole portal: on the live database, two of these at the same
// moment can deadlock in Strapi's file-link table (seen 18 Nov 2026, Release 1).
// Downloads and uploads still run in parallel; only this short save waits.
// A server error (e.g. a deadlock) is retried once; the save only sets the
// candidate's CV / photo, so repeating it is safe.
const linkQueue = (globalThis.__recruitlyFileLinkQueue ??= { tail: Promise.resolve() });

function oneAtATime(task) {
    const run = linkQueue.tail.then(task, task);
    linkQueue.tail = run.catch(() => {});
    return run;
}

export async function saveFileLinks(portalDocumentId, update, { request = strapiRequest, retryDelayMs = 500 } = {}) {
    const put = () =>
        request(`/candidates/${encodeURIComponent(portalDocumentId)}`, {
            method: "PUT",
            query: { status: "published" },
            body: { data: update },
        });

    return oneAtATime(async () => {
        try {
            return await put();
        } catch (error) {
            if (!(Number(error?.status) >= 500)) throw error;
            console.warn(`[RECRUITLY_FILES] Saving file links failed (${error?.message}); retrying once`);
            await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
            return put();
        }
    });
}

const KINDS = [
    { key: "fullCandidateProfile", field: "CV", label: "Full Candidate Profile", missing: "No Full Candidate Profile in Recruitly; imported without a CV" },
    { key: "photo", field: "profileImage", label: "Photo", missing: "No photo in Recruitly; the portal shows the placeholder" },
];

// Returns { cv, photo, notes } where cv / photo is
// "added" | "updated" | "unchanged" | "missing" | "failed" | "unreadable" (photo only:
// not a picture and not a readable PDF; not stored, not tried again).
// `files` (optional): the candidate's allowed Recruitly files, already listed
// by the caller (saves a call); otherwise they are listed here.
export async function syncCandidateFiles({ recruitlyCandidateId, portalDocumentId, counter, files }) {
    const result = { cv: "missing", photo: "missing", notes: [] };

    const [listed, current] = await Promise.all([
        files ? Promise.resolve(files) : listCandidateFiles(recruitlyCandidateId, { counter }),
        strapiRequest(`/candidates/${encodeURIComponent(portalDocumentId)}`, {
            query: {
                status: "published",
                fields: ["documentId"],
                populate: {
                    CV: { fields: ["id", "caption", "name"] },
                    profileImage: { fields: ["id", "caption", "name", "mime", "ext"] },
                },
            },
        }).then((json) => json?.data),
    ]);
    const newest = latestFiles(listed);

    const update = {};
    const toDelete = [];
    const notes = { CV: [], profileImage: [] };

    // CV and photo are copied at the same time (Recruitly takes ~1 s per download).
    await Promise.all(
        KINDS.map(async (kind) => {
            const outKey = kind.field === "CV" ? "cv" : "photo";
            const recruitlyFile = newest[kind.key];
            const existing = current?.[kind.field] || null;

            if (!recruitlyFile) {
                result[outKey] = "missing";
                notes[kind.field].push(kind.missing);
                return; // never remove what the portal already has
            }

            // Unchanged in Recruitly – except a photo stored as a PDF by an earlier
            // import, which is turned into a picture now.
            if (existing?.caption === tagFor(recruitlyFile.id) && !(kind.field === "profileImage" && storedIsPdf(existing))) {
                result[outKey] = "unchanged";
                return;
            }

            try {
                if (Number(recruitlyFile.size) > MAX_FILE_BYTES) {
                    throw new Error(`file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
                }
                const { buffer } = await downloadFile(recruitlyFile, { counter });
                let store = {
                    buffer,
                    filename: recruitlyFile.name || `${kind.label}.${recruitlyFile.extension || "bin"}`,
                    contentType: contentTypeFor(recruitlyFile),
                    note: "",
                };
                if (kind.field === "profileImage") {
                    const photo = await photoToStore(recruitlyFile, buffer);
                    if (photo.unreadable) {
                        result[outKey] = "unreadable";
                        notes[kind.field].push(photo.unreadable);
                        return; // never remove what the portal already has
                    }
                    store = photo;
                }
                const uploaded = await strapiUploadFile({
                    buffer: store.buffer,
                    filename: store.filename,
                    contentType: store.contentType,
                    caption: tagFor(recruitlyFile.id),
                    alternativeText: kind.label,
                });
                if (store.note) notes[kind.field].push(store.note);
                update[kind.field] = uploaded.id;
                result[outKey] = existing ? "updated" : "added";
                if (existing?.id && String(existing.caption || "").startsWith(RECRUITLY_FILE_TAG)) toDelete.push(existing.id);
            } catch (error) {
                result[outKey] = "failed";
                notes[kind.field].push(`${kind.label} could not be copied (${error?.message || "error"}); the candidate was still imported`);
            }
        })
    );
    // Notes in a fixed order (CV first), whatever finished first.
    result.notes.push(...notes.CV, ...notes.profileImage);

    if (Object.keys(update).length) {
        await saveFileLinks(portalDocumentId, update);
        // Only after the candidate points at the new file: remove the old one the import had added.
        for (const id of toDelete) {
            try {
                await strapiDeleteFile(id);
            } catch {
                // An old copy left in the media library is harmless; never fail the import for it.
            }
        }
    }

    return result;
}
