// audit.test.js - asset / branding audit of the built static site (built/packaged).
// The site must not ship third-party product artwork (micro:bit, MakeCode, Microsoft store badges, Kodu)
// and must not contain such names in its file names or its HTML pages.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "..", "..", "built", "packaged");

/** Recursively lists all files below a directory. */
function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true })
        .flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

test("no third-party product artwork in file names", () => {
    const bad = walk(DIR).filter(f => /microbit|makecode|kodu|windowsstorebag|visualstudio/i.test(path.basename(f)));
    assert.deepEqual(bad, []);
});

test("html pages contain no telemetry and no vendor URLs", () => {
    for (const f of walk(DIR).filter(f => f.endsWith(".html") && !f.includes("/docs/") && !f.includes("/docfiles/"))) {
        const html = fs.readFileSync(f, "utf8").replace(/<!--[\s\S]*?-->/g, "");   // ignore comments
        assert.doesNotMatch(html, /dc\.services\.visualstudio|makecode\.com|microbit\.org/i, f);
    }
});
