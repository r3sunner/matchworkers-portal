// Offline tests: private documents (files open only through the portal,
// with fresh short-lived links). Run: node --test scripts/test-private-files.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.STRAPI_BASE_URL = "http://strapi.test/api";
process.env.STRAPI_TOKEN = "FAKE-TOKEN";
process.env.NEXT_PUBLIC_APP_URL = "https://portal.test";

const { storedFileUrl, isSignedUrl, freshFileUrl, signedFileLink, portalFileLinksInText, portalBaseUrl } = await import("../lib/server/privateFiles.js");
const { fileLink, cvFileName, portalLinksDeep } = await import("../lib/fileLink.js");

const BUCKET = "https://bucket.s3.eu-north-1.amazonaws.com";
const SIGNED = `${BUCKET}/cv_ab12.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=x&X-Amz-Date=20261202T000000Z&X-Amz-Expires=900&X-Amz-Signature=deadbeef&X-Amz-SignedHeaders=host&x-id=GetObject`;

test("stored address drops the signature", () => {
    assert.equal(storedFileUrl(SIGNED), `${BUCKET}/cv_ab12.pdf`);
    assert.equal(storedFileUrl("/uploads/a.pdf?x=1"), "/uploads/a.pdf");
    assert.equal(storedFileUrl(""), "");
    assert.equal(storedFileUrl("not a url"), "");
});

test("signed links are recognised", () => {
    assert.equal(isSignedUrl(SIGNED), true);
    assert.equal(isSignedUrl(`${BUCKET}/cv_ab12.pdf`), false);
});

test("fileLink sends every file through the media proxy", () => {
    // The signature is dropped: the page never holds a usable storage link.
    assert.equal(fileLink(SIGNED), `/api/media/proxy/?url=${encodeURIComponent(`${BUCKET}/cv_ab12.pdf`)}`);
    assert.equal(fileLink(`${BUCKET}/photo_1.jpg`), `/api/media/proxy/?url=${encodeURIComponent(`${BUCKET}/photo_1.jpg`)}`);
    assert.equal(fileLink("/uploads/a.pdf"), "/api/media/proxy/?url=%2Fuploads%2Fa.pdf");
    assert.equal(fileLink(""), "");
    assert.equal(fileLink(null), "");
});

test("fileLink leaves proxy, blob and data links alone", () => {
    assert.equal(fileLink("/api/media/proxy/?url=x"), "/api/media/proxy/?url=x");
    assert.equal(fileLink("blob:http://x/1"), "blob:http://x/1");
    assert.equal(fileLink("data:image/png;base64,AA"), "data:image/png;base64,AA");
    // The portal's own pictures stay as they are.
    assert.equal(fileLink("/images/default-avatar.jpg"), "/images/default-avatar.jpg");
});

test("fresh link: looks the file up by its stored address and returns Strapi's new signed link", async () => {
    let asked = null;
    const request = async (path, opts) => { asked = { path, opts }; return [{ url: `${BUCKET}/cv_ab12.pdf?X-Amz-Signature=new` }]; };
    const fresh = await freshFileUrl(SIGNED, { request });
    assert.equal(fresh, `${BUCKET}/cv_ab12.pdf?X-Amz-Signature=new`);
    assert.equal(asked.path, "/upload/files");
    assert.deepEqual(asked.opts.query.filters, { url: { $eq: `${BUCKET}/cv_ab12.pdf` } });
});

test("fresh link: file unknown to Strapi → the given address is used", async () => {
    assert.equal(await freshFileUrl(SIGNED, { request: async () => [] }), SIGNED);
});

test("fresh link: lookup refused (no permission) → the given address is used, no crash", async () => {
    const request = async () => { const e = new Error("Forbidden"); e.status = 403; throw e; };
    assert.equal(await freshFileUrl(SIGNED, { request }), SIGNED);
});

test("fresh link: files saved on the admin server (/uploads) are not looked up", async () => {
    let called = false;
    assert.equal(await freshFileUrl("/uploads/a.pdf", { request: async () => { called = true; return []; } }), "/uploads/a.pdf");
    assert.equal(called, false);
});

test("notification text: signed links become lasting portal links", () => {
    const out = portalFileLinksInText(`Offer Letter Name: a.pdf\nOffer Letter URL: ${SIGNED}\nUploaded By: X`);
    assert.ok(!out.includes("X-Amz-Signature"));
    assert.ok(out.includes(`Offer Letter URL: https://portal.test/api/media/proxy/?url=${encodeURIComponent(`${BUCKET}/cv_ab12.pdf`)}\n`));
    assert.ok(out.startsWith("Offer Letter Name: a.pdf\n") && out.endsWith("\nUploaded By: X"));
});

test("notification text without signed links is unchanged", () => {
    const t = `Offer Letter URL: N/A\nVideo: https://youtu.be/x?t=1`;
    assert.equal(portalFileLinksInText(t), t);
    assert.equal(portalFileLinksInText(undefined), "");
});

test("portal address comes from the settings, else the fallback", () => {
    assert.equal(portalBaseUrl("http://x"), "https://portal.test");
    const keep = process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.NEXT_PUBLIC_APP_URL;
    const keepBase = process.env.NEXT_PUBLIC_BASE_URL;
    delete process.env.NEXT_PUBLIC_BASE_URL;
    assert.equal(portalBaseUrl("http://fallback/"), "http://fallback");
    process.env.NEXT_PUBLIC_APP_URL = keep;
    if (keepBase !== undefined) process.env.NEXT_PUBLIC_BASE_URL = keepBase;
});

// r10: CV download name and documents straight from storage.
test("file link carries the download name only when given", () => {
    const url = `${BUCKET}/cv_ab12.pdf`;
    assert.equal(fileLink(url), `/api/media/proxy/?url=${encodeURIComponent(url)}`);
    assert.equal(
        fileLink(url, "CA-1234 Full Candidate Profile"),
        `/api/media/proxy/?url=${encodeURIComponent(url)}&name=${encodeURIComponent("CA-1234 Full Candidate Profile")}`
    );
    assert.equal(fileLink(url, "   "), `/api/media/proxy/?url=${encodeURIComponent(url)}`);
    assert.ok(!fileLink(SIGNED, "x").includes("X-Amz-Signature"));
    assert.equal(fileLink("/images/default-avatar.jpg", "x"), "/images/default-avatar.jpg");
});

test("CV download name: CA number, else reference number, else name", () => {
    assert.equal(cvFileName({ caNumber: "CA-1234", referenceNumber: "R-9", fullName: "A B" }), "CA-1234 Full Candidate Profile");
    assert.equal(cvFileName({ referenceNumber: "R-9", fullName: "A B" }), "R-9 Full Candidate Profile");
    assert.equal(cvFileName({ fullName: "Asha Rai" }), "Asha Rai Full Candidate Profile");
    assert.equal(cvFileName({ attributes: { caNumber: "CA-7" } }), "CA-7 Full Candidate Profile");
    assert.equal(cvFileName(null), "Full Candidate Profile");
    assert.equal(cvFileName({ data: { caNumber: "CA-8", referenceNumber: "CAN_8" }, meta: {} }), "CA-8 Full Candidate Profile");
    assert.equal(cvFileName({ data: { referenceNumber: "CAN_8" } }), "CAN_8 Full Candidate Profile");
});

test("signed storage link asks Strapi with the stored address and the name", async () => {
    let asked = null;
    const request = async (path, opts) => {
        asked = { path, opts };
        return { url: `${BUCKET}/cv_ab12.pdf?X-Amz-Signature=abc`, name: "CA-1 Full Candidate Profile.pdf", mime: "application/pdf" };
    };
    const link = await signedFileLink(SIGNED, "CA-1 Full Candidate Profile", { request });
    assert.equal(asked.path, "/file-link");
    assert.deepEqual(asked.opts.query, { url: `${BUCKET}/cv_ab12.pdf`, name: "CA-1 Full Candidate Profile" });
    assert.equal(link.url, `${BUCKET}/cv_ab12.pdf?X-Amz-Signature=abc`);
    assert.equal(link.name, "CA-1 Full Candidate Profile.pdf");
    assert.equal(link.mime, "application/pdf");
});

test("signed storage link: local files and Strapi errors fall back (null)", async () => {
    let called = false;
    const request = async () => { called = true; return {}; };
    assert.equal(await signedFileLink("/uploads/a.pdf", "x", { request }), null);
    assert.equal(called, false);
    const failing = async () => { const e = new Error("no route"); e.status = 404; throw e; };
    assert.equal(await signedFileLink(`${BUCKET}/a.pdf`, "x", { request: failing }), null);
    const notBucket = async () => ({ url: null, name: "a.pdf", mime: "application/pdf" });
    assert.deepEqual(await signedFileLink(`${BUCKET}/a.pdf`, "", { request: notBucket }), { url: null, name: "a.pdf", mime: "application/pdf" });
});

test("Strapi record passed on as it is: every file url becomes a portal link", () => {
    const record = {
        data: {
            companyName: "Test Co",
            website: "https://example.com",
            logo: { id: 4, name: "logo.png", url: SIGNED, formats: { thumbnail: { url: `${BUCKET}/thumb_logo.png?X-Amz-Signature=abc` } } },
            image: { url: "/uploads/photo.png" },
            documents: [{ file: { url: SIGNED } }],
        },
    };
    const out = portalLinksDeep(record);
    const text = JSON.stringify(out);
    assert.doesNotMatch(text, /X-Amz-Signature/);
    assert.equal(out.data.logo.url, fileLink(SIGNED));
    assert.equal(out.data.logo.formats.thumbnail.url, fileLink(`${BUCKET}/thumb_logo.png`));
    assert.equal(out.data.image.url, fileLink("/uploads/photo.png"));
    assert.equal(out.data.documents[0].file.url, fileLink(SIGNED));
    assert.equal(out.data.website, "https://example.com");
    assert.equal(out.data.companyName, "Test Co");
    assert.equal(out.data.logo.id, 4);
});

test("Strapi record copy: input unchanged; empty and portal links kept", () => {
    const record = { logo: { url: SIGNED }, image: { url: "" }, photo: { url: "/api/media/proxy/?url=x" }, none: null };
    const out = portalLinksDeep(record);
    assert.equal(record.logo.url, SIGNED);
    assert.equal(out.image.url, "");
    assert.equal(out.photo.url, "/api/media/proxy/?url=x");
    assert.equal(out.none, null);
    assert.equal(portalLinksDeep(null), null);
});
