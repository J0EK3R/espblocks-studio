// postbuild-static.js - privacy / branding clean-up of the `pxt staticpkg` output.
//
// The PXT static package ships page templates that embed Microsoft's Application
// Insights telemetry loader. ESPBlocks Studio must not phone home, so this script
//   * replaces the telemetry loader in every HTML page by a no-op,
//   * deletes the bundled ai.2.min.js,
//   * removes third-party artwork and installs our own favicon,
//   * makes the cloud "region" lookup a no-op (the app is fully static).
// Usage: node scripts/postbuild-static.js [packagedDir]   (default built/packaged)
"use strict";
const fs = require("fs");
const path = require("path");

const dir = path.resolve(process.argv[2] || path.join(__dirname, "..", "built", "packaged"));

/** Matches the whole <script> element that defines window.loadAppInsights. */
const LOADER_RE = /<script type="text\/javascript">\s*window\.loadAppInsights = function[\s\S]*?<\/script>/;
/** Replacement: the app only checks that the function exists. */
const NOOP = '<script type="text/javascript">window.loadAppInsights = function () { /* telemetry disabled */ };</script>';

let patched = 0;
for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".html")) continue;
    const full = path.join(dir, file);
    const html = fs.readFileSync(full, "utf8");
    // the replacement must use a function so "$" sequences in NOOP are not interpreted
    const out = html.replace(LOADER_RE, () => NOOP).replace(/"cdnUrl": "[^"]*"/, '"cdnUrl": ""');
    if (out !== html) { fs.writeFileSync(full, out); patched++; }
}
fs.rmSync(path.join(dir, "ai.2.min.js"), { force: true });

// Third-party artwork shipped by pxt-core that is not part of ESPBlocks Studio (store badge, Kodu / VS Code
// cards, docs logo). None of it is referenced by the editor; the favicon is replaced by our own.
for (const asset of ["images/windowsstorebag.png", "images/newkodu.png", "images/microbit.bw.svg", "images/newvisualstudiocode.png", "docfiles/logo.png", "codeembed.html", "runnertest.html", "skillmap.html"]) {
    fs.rmSync(path.join(dir, asset), { force: true });
}
fs.copyFileSync(path.join(__dirname, "..", "docs", "static", "favicon.ico"), path.join(dir, "favicon.ico"));
require("./build-flasher-assets").copyFlasherAssets(dir);   // firmware + esptool-js for the browser flasher
console.log(`postbuild-static: patched ${patched} html file(s) in ${dir}`);
