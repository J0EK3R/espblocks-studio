// postbuild-static.js - privacy / branding clean-up of the `pxt staticpkg` output.
//
// The PXT static package ships page templates that embed Microsoft's Application
// Insights telemetry loader. ESPBlocks Studio must not phone home, so this script
//   * replaces the telemetry loader in every HTML page by a no-op,
//   * deletes the bundled ai.2.min.js,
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
console.log(`postbuild-static: patched ${patched} html file(s) in ${dir}`);
