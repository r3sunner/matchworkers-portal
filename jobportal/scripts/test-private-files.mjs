// Offline tests: private documents (files open only through the portal,
// with fresh short-lived links). Run: node --test scripts/test-private-files.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.STRAPI_BASE_URL = "http://strapi.test/api";
process.env.STRAPI_TOKEN = "FAKE-TOKEN";
process.env.NEXT_PUBLIC_APP_URL = "https://portal.test";

const { storedFileUrl, isSignedUrl, freshFileUrl, portalFileLinksInText, portalBaseUrl } = await import("../lib/server/privateFiles.js");
const { fileLink } = await import("../lib/fileLink.js");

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
