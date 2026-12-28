// serve-static.js - tiny static file server used by the browser tests and for local preview.
//
// Usage: node scripts/serve-static.js <dir> <port> [urlPrefix]
// With a urlPrefix (e.g. /espblocks-studio) the site is served below that path, the same
// way GitHub Pages serves a project site, so route-prefixed builds can be tested.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");

const TYPES = {
    ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css",
    ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".woff": "font/woff",
    ".woff2": "font/woff2", ".ttf": "font/ttf", ".wav": "audio/wav", ".md": "text/markdown",
    ".py": "text/x-python", ".zip": "application/zip"
};

/**
 * Starts the server and returns the http.Server (listening).
 * @param {string} root directory to serve
 * @param {number} port TCP port (0 = random)
 * @param {string} prefix URL path prefix without trailing slash, may be empty
 */
function serve(root, port, prefix = "") {
    root = path.resolve(root);
    const server = http.createServer((req, res) => {
        let url = decodeURIComponent(req.url.split("?")[0]);
        if (prefix && url.startsWith(prefix)) url = url.slice(prefix.length) || "/";
        else if (prefix) { res.writeHead(404).end("outside prefix"); return; }
        if (url.endsWith("/")) url += "index.html";
        const file = path.join(root, path.normalize(url));
        // never leave the served directory
        if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            res.writeHead(404).end("not found");
            return;
        }
        res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise(resolve => server.listen(port, "127.0.0.1", () => resolve(server)));
}

module.exports = { serve };

if (require.main === module) {
    serve(process.argv[2] || "built/packaged", Number(process.argv[3] || 8123), process.argv[4] || "")
        .then(s => console.log(`serving on http://127.0.0.1:${s.address().port}${process.argv[4] || ""}/`));
}
