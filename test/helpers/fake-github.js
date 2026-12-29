// fake-github.js - an in-memory GitHub server for the tests of the repository storage (editor/gitstore).
//
// It speaks exactly the calls github.ts makes and reproduces what the real API was MEASURED to do (task 222 spike):
//   - an empty repository answers 409 "Git Repository is empty." on every Git Data call, GET repo is 200, the first commit
//     comes from PUT contents (which creates the branch);
//   - POST trees with base_tree, inline content, sha:null deletes; deleting a path that does not exist is 422 "GitRPC::BadObjectState";
//     deleting the last file of a folder removes the folder; git object ids are the real sha-1 values;
//   - PATCH ref with force:false answers 422 "Update is not a fast forward" when the branch moved;
//   - ref and commit reads carry "Cache-Control: private, max-age=60" (a browser may then serve stale heads unless cache:no-store);
//   - 401 "Bad credentials", 404 for unknown repositories / no access, 403 "Resource not accessible by personal access token"
//     for a token without write access, CORS headers like api.github.com.
// Test switches: offline, failOnce rules, beforePatch hook (another client commits between our read and our PATCH), staleRefOnce,
// and a request log that tests scan (token only in the Authorization header).
"use strict";
const http = require("http");
const crypto = require("crypto");

const sha1 = buf => crypto.createHash("sha1").update(buf).digest("hex");
const blobSha = buf => sha1(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf]));

/** Sort key of a tree entry: name bytes, folders as "name/". */
const keyOf = (name, isTree) => Buffer.from(isTree ? name + "/" : name);

class FakeGitHub {
    /** @param {{repo?:string, empty?:boolean, isPrivate?:boolean, branch?:string, archived?:boolean}} opts */
    constructor(opts = {}) {
        this.repo = opts.repo || "owner/store";
        this.isPrivate = opts.isPrivate !== false;
        this.archived = !!opts.archived;
        this.branch = opts.branch || "main";
        this.tokens = new Map();                 // token -> { write, repos: "*" | [names], expired }
        this.blobs = new Map();                  // sha -> Buffer
        this.trees = new Map();                  // sha -> [{name, mode, type, sha}]
        this.commits = new Map();                // sha -> {tree, parents, message}
        this.head = null;                        // commit sha of the branch, null = empty repository
        this.log = [];                           // every request: {method, path, headers, body}
        this.offline = false;
        this.rules = [];                         // failOnce rules
        this.beforePatch = null;                 // async () => void, called before a ref PATCH is evaluated
        this.staleRefOnce = false;
        this.extraRepos = 0;                     // how many more repositories /user/repos lists
        this.history = [];                       // commit shas in order
        this.clock = 1700000000;
        if (!opts.empty) this.commitFiles({ "README.md": "# store\n" }, "Initial commit");
    }

    /** Registers a token. */
    addToken(token, { write = true, repos = "*" } = {}) {
        this.tokens.set(token, { write, repos });
    }

    // ---- git objects ------------------------------------------------------------------------------------------------

    storeBlob(buf) {
        const sha = blobSha(buf);
        this.blobs.set(sha, buf);
        return sha;
    }

    /** Stores a tree (entries in any order) and returns its sha. */
    storeTree(entries) {
        const sorted = entries.slice().sort((a, b) => Buffer.compare(keyOf(a.name, a.type === "tree"), keyOf(b.name, b.type === "tree")));
        const parts = [];
        for (const e of sorted) parts.push(Buffer.from(`${e.type === "tree" ? "40000" : e.mode} ${e.name}\0`), Buffer.from(e.sha, "hex"));
        const body = Buffer.concat(parts);
        const sha = sha1(Buffer.concat([Buffer.from(`tree ${body.length}\0`), body]));
        this.trees.set(sha, sorted);
        return sha;
    }

    /** Loads a tree as a nested object { name: {blob, mode} | {dir: {...}} }. */
    load(sha) {
        const out = {};
        if (!sha) return out;
        for (const e of this.trees.get(sha)) out[e.name] = e.type === "tree" ? { dir: this.load(e.sha) } : { blob: e.sha, mode: e.mode };
        return out;
    }

    /** Stores a nested object; empty folders are dropped. Returns the sha (or null when empty). */
    save(obj) {
        const entries = [];
        for (const name of Object.keys(obj)) {
            const n = obj[name];
            if (n.dir) { const sha = this.save(n.dir); if (sha) entries.push({ name, mode: "040000", type: "tree", sha }); }
            else entries.push({ name, mode: n.mode, type: "blob", sha: n.blob });
        }
        return entries.length ? this.storeTree(entries) : null;
    }

    /** Applies tree entries (the POST trees body) to the tree `base`; throws {status:422,...} like GitHub. */
    applyEntries(base, entries) {
        const root = this.load(base);
        for (const e of entries) {
            const parts = e.path.split("/");
            let at = root;
            for (const p of parts.slice(0, -1)) {
                if (e.sha === null && !(at[p] && at[p].dir)) throw { status: 422, message: "GitRPC::BadObjectState" };
                at = (at[p] && at[p].dir) ? at[p].dir : (at[p] = { dir: {} }).dir;
            }
            const last = parts[parts.length - 1];
            if (e.sha === null) {
                if (!at[last]) throw { status: 422, message: "GitRPC::BadObjectState" };
                delete at[last];
            } else if (typeof e.content === "string") at[last] = { blob: this.storeBlob(Buffer.from(e.content, "utf8")), mode: e.mode || "100644" };
            else at[last] = { blob: e.sha, mode: e.mode || "100644" };
        }
        return this.save(root) || this.storeTree([]);
    }

    /** A direct server-side commit of files ({path: text|null}) on the branch: another client or another app. */
    commitFiles(files, message = "external change") {
        const base = this.head ? this.commits.get(this.head).tree : null;
        const entries = Object.keys(files).map(path => ({ path, mode: "100644", type: "blob", ...(files[path] === null ? { sha: null } : { content: files[path] }) }));
        const tree = this.applyEntries(base, entries);
        return this.makeCommit(tree, this.head ? [this.head] : [], message, true);
    }

    makeCommit(tree, parents, message, advance) {
        const sha = sha1(Buffer.from(`commit ${tree} ${parents.join(",")} ${message} ${this.clock++}`));
        this.commits.set(sha, { tree, parents, message });
        if (advance) { this.head = sha; this.history.push(sha); }
        return sha;
    }

    /** All files at the head: { path: text }. */
    files(commit = this.head) {
        const out = {};
        const walk = (sha, prefix) => {
            for (const e of this.trees.get(sha)) {
                if (e.type === "tree") walk(e.sha, prefix + e.name + "/");
                else out[prefix + e.name] = this.blobs.get(e.sha).toString("utf8");
            }
        };
        if (commit) walk(this.commits.get(commit).tree, "");
        return out;
    }

    /** The blob sha of every file at the head: { path: sha }. */
    blobShas(commit = this.head) {
        const out = {};
        const walk = (sha, prefix) => { for (const e of this.trees.get(sha)) e.type === "tree" ? walk(e.sha, prefix + e.name + "/") : out[prefix + e.name] = e.sha; };
        if (commit) walk(this.commits.get(commit).tree, "");
        return out;
    }

    /** Folder tree sha of `path` at the head, or null. */
    treeShaOf(path) {
        let sha = this.commits.get(this.head).tree;
        for (const p of path.split("/")) {
            const e = this.trees.get(sha).find(x => x.name === p && x.type === "tree");
            if (!e) return null;
            sha = e.sha;
        }
        return sha;
    }

    // ---- server ----------------------------------------------------------------------------------------------------

    /** Starts listening on a free port; returns the base URL. */
    async start() {
        this.server = http.createServer((req, res) => { this.handle(req, res).catch(e => { try { res.writeHead(500); res.end(String(e && e.stack || e)); } catch (x) { /* closed */ } }); });
        this.sockets = new Set();
        this.server.on("connection", s => { this.sockets.add(s); s.on("close", () => this.sockets.delete(s)); });
        await new Promise(r => this.server.listen(0, "127.0.0.1", r));
        this.url = `http://127.0.0.1:${this.server.address().port}`;
        return this.url;
    }

    async stop() {
        for (const s of this.sockets) s.destroy();
        await new Promise(r => this.server.close(r));
    }

    /** Makes the next matching request fail with {status, body, headers}. `match(method, path)` -> bool. */
    failOnce(match, status, body = { message: "injected" }, headers = {}) {
        this.rules.push({ match, status, body, headers });
    }

    send(res, status, body, extra = {}) {
        const text = body === undefined ? "" : JSON.stringify(body);
        const headers = { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-expose-headers": "etag, x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset, x-ratelimit-used", "x-ratelimit-remaining": "4999", ...extra };
        for (const k of Object.keys(headers)) if (headers[k] === undefined) delete headers[k];
        res.writeHead(status, headers);
        res.end(text);
    }

    async handle(req, res) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const raw = Buffer.concat(chunks).toString("utf8");
        const url = new URL(req.url, this.url);
        const path = url.pathname;
        if (req.method === "OPTIONS") {
            res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE", "access-control-allow-headers": "authorization,content-type,accept" });
            return res.end();
        }
        const body = raw ? JSON.parse(raw) : undefined;
        this.log.push({ method: req.method, path: path + url.search, headers: { ...req.headers }, body: raw });
        if (this.offline) { req.socket.destroy(); return; }
        const rule = this.rules.findIndex(r => r.match(req.method, path));
        if (rule >= 0) { const r = this.rules.splice(rule, 1)[0]; return this.send(res, r.status, r.body, r.headers); }
        // authentication
        const auth = /^Bearer (.+)$/.exec(req.headers.authorization || "");
        const tok = auth && this.tokens.get(auth[1]);
        if (!tok) return this.send(res, 401, { message: "Bad credentials" }, { "x-ratelimit-remaining": undefined });
        const m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
        if (path === "/user/repos") {
            const list = [{ full_name: this.repo }];
            for (let i = 0; i < this.extraRepos; i++) list.push({ full_name: "owner/other" + i });
            return this.send(res, 200, list.slice(0, Number(url.searchParams.get("per_page")) || 30));
        }
        if (!m) return this.send(res, 404, { message: "Not Found" });
        const full = decodeURIComponent(m[1]) + "/" + decodeURIComponent(m[2]);
        if (full !== this.repo || !(tok.repos === "*" || tok.repos.includes(full))) return this.send(res, 404, { message: "Not Found" });
        const sub = m[3] || "";
        const write = req.method !== "GET";
        if (write && !tok.write) return this.send(res, 403, { message: "Resource not accessible by personal access token" });
        return this.route(req, res, req.method, sub, body, tok);
    }

    async route(req, res, method, sub, body, tok) {
        const empty = () => this.head === null;
        if (sub === "" && method === "GET") {
            return this.send(res, 200, { full_name: this.repo, private: this.isPrivate, archived: this.archived, default_branch: this.branch, size: empty() ? 0 : 1, permissions: { admin: false, push: tok.write, pull: true } });
        }
        if (sub.startsWith("/contents/") && method === "PUT") {
            if (!empty()) return this.send(res, 422, { message: "sha wasn't supplied" });
            const path = sub.slice("/contents/".length).split("/").map(decodeURIComponent).join("/");
            const sha = this.commitFiles({ [path]: Buffer.from(body.content, "base64").toString("utf8") }, body.message);
            return this.send(res, 201, { commit: { sha } });
        }
        if (sub.startsWith("/git/") && empty()) return this.send(res, 409, { message: "Git Repository is empty." });
        let g;
        if ((g = /^\/git\/ref\/heads\/(.+)$/.exec(sub)) && method === "GET") {
            if (decodeURIComponent(g[1]) !== this.branch) return this.send(res, 404, { message: "Not Found" });
            let sha = this.head;
            if (this.staleRefOnce && this.history.length > 1) { sha = this.history[this.history.length - 2]; this.staleRefOnce = false; }
            return this.send(res, 200, { ref: "refs/heads/" + this.branch, object: { sha, type: "commit" } }, { "cache-control": "private, max-age=60, s-maxage=60" });
        }
        if ((g = /^\/git\/commits\/([0-9a-f]{40})$/.exec(sub)) && method === "GET") {
            const c = this.commits.get(g[1]);
            if (!c) return this.send(res, 404, { message: "Not Found" });
            return this.send(res, 200, { sha: g[1], tree: { sha: c.tree }, parents: c.parents.map(sha => ({ sha })), message: c.message }, { "cache-control": "private, max-age=60, s-maxage=60" });
        }
        if ((g = /^\/git\/trees\/([0-9a-f]{40})$/.exec(sub)) && method === "GET") {
            if (!this.trees.has(g[1])) return this.send(res, 404, { message: "Not Found" });
            const recursive = new URL(req.url, this.url).searchParams.get("recursive");
            const out = [];
            const walk = (sha, prefix) => {
                for (const e of this.trees.get(sha)) {
                    out.push({ path: prefix + e.name, mode: e.type === "tree" ? "040000" : e.mode, type: e.type, sha: e.sha, ...(e.type === "tree" ? {} : { size: this.blobs.get(e.sha).length }) });
                    if (e.type === "tree" && recursive) walk(e.sha, prefix + e.name + "/");
                }
            };
            walk(g[1], "");
            return this.send(res, 200, { sha: g[1], tree: out, truncated: false }, { "cache-control": "private, max-age=86400" });
        }
        if ((g = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(sub)) && method === "GET") {
            const b = this.blobs.get(g[1]);
            if (!b) return this.send(res, 404, { message: "Not Found" });
            return this.send(res, 200, { sha: g[1], encoding: "base64", content: b.toString("base64").replace(/(.{60})/g, "$1\n"), size: b.length });
        }
        if (sub === "/git/trees" && method === "POST") {
            if (body.base_tree && !this.trees.has(body.base_tree)) return this.send(res, 422, { message: "base tree not found" });
            try { return this.send(res, 201, { sha: this.applyEntries(body.base_tree, body.tree) }); }
            catch (e) { if (e.status) return this.send(res, e.status, { message: e.message }); throw e; }
        }
        if (sub === "/git/commits" && method === "POST") {
            if (!this.trees.has(body.tree) || !body.parents.every(p => this.commits.has(p))) return this.send(res, 422, { message: "Object does not exist" });
            const sha = this.makeCommit(body.tree, body.parents, body.message, false);
            return this.send(res, 201, { sha });
        }
        if ((g = /^\/git\/refs\/heads\/(.+)$/.exec(sub)) && method === "PATCH") {
            if (this.beforePatch) { const h = this.beforePatch; this.beforePatch = null; await h(); }
            if (decodeURIComponent(g[1]) !== this.branch) return this.send(res, 422, { message: "Reference does not exist" });
            if (!this.commits.has(body.sha)) return this.send(res, 422, { message: "Object does not exist" });
            if (body.force !== true && !this.isDescendant(body.sha, this.head)) return this.send(res, 422, { message: "Update is not a fast forward" });
            this.head = body.sha;
            this.history.push(body.sha);
            return this.send(res, 200, { ref: "refs/heads/" + this.branch, object: { sha: body.sha } });
        }
        return this.send(res, 404, { message: "Not Found" });
    }

    /** True when `sha` has `ancestor` in its history (or is it). */
    isDescendant(sha, ancestor) {
        for (let cur = [sha]; cur.length;) {
            const c = cur.pop();
            if (c === ancestor) return true;
            cur.push(...this.commits.get(c).parents);
        }
        return false;
    }
}

module.exports = { FakeGitHub, blobSha, sha1 };
