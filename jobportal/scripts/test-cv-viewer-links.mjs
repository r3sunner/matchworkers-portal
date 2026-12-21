import test from "node:test";
import assert from "node:assert/strict";
import { linkBox, safeLinkUrl, streamLink } from "../lib/cvViewerLinks.js";

test("web and mail links are kept", () => {
    assert.equal(safeLinkUrl("https://example.com/video?x=1"), "https://example.com/video?x=1");
    assert.equal(safeLinkUrl("http://example.com/"), "http://example.com/");
    assert.equal(safeLinkUrl("mailto:test@example.com"), "mailto:test@example.com");
});

test("script and other links are dropped", () => {
    assert.equal(safeLinkUrl("javascript:alert(1)"), null);
    assert.equal(safeLinkUrl("JAVASCRIPT:alert(1)"), null);
    assert.equal(safeLinkUrl("data:text/html,hi"), null);
    assert.equal(safeLinkUrl("file:///etc/passwd"), null);
    assert.equal(safeLinkUrl(""), null);
    assert.equal(safeLinkUrl(undefined), null);
    assert.equal(safeLinkUrl("not a link"), null);
});

test("a link box on an upright page lands top-left based", () => {
    // A4-ish page 600 pt high at scale 2: transform [2,0,0,-2,0,1200]
    const box = linkBox([100, 500, 300, 520], [2, 0, 0, -2, 0, 1200]);
    assert.deepEqual(box, { left: 200, top: 160, width: 400, height: 40 });
});

test("a link box on a page turned 90 degrees keeps a positive size", () => {
    const box = linkBox([100, 500, 300, 520], [0, 2, 2, 0, 0, 0]);
    assert.deepEqual(box, { left: 1000, top: 200, width: 40, height: 400 });
});

test("stream link adds stream=1 to portal links", () => {
    assert.equal(streamLink("/api/media/proxy/?url=x&name=y"), "/api/media/proxy/?url=x&name=y&stream=1");
    assert.equal(streamLink("/file.pdf"), "/file.pdf?stream=1");
});
