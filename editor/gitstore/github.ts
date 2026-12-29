// github.ts - the GitHub implementation of RepoProvider (REST + Git Data API). The ONLY file that talks to api.github.com.
//
// Facts this code relies on were measured against the real API (task 222 spike, see tasks/222-espblocks-git-storage/spike.md):
//   - every read uses cache:"no-store" (GitHub's ref answers are cacheable for 60 s, the browser would serve stale heads);
//   - an EMPTY repository answers 409 on the Git Data calls, the first commit is made with the Contents API;
//   - a commit is: POST tree (base_tree + entries, inline content, sha:null deletes), POST commit, PATCH ref with force:false;
//     a moved branch answers 422 "Update is not a fast forward" and is NEVER forced;
//   - the token only travels in the Authorization header to the API base, never in a URL, body, log or error text.
// Every write path is checked by assertOwnPath (provider.ts) before anything is sent.

import { Change, GitStoreError, RemoteNode, RepoInfo, RepoProvider, Snapshot, assertOwnFolder, assertOwnPath } from "./provider";
import { PREFIX } from "./layout";
import { redact } from "./token-store";

/** The production API address. */
export const API_BASE = "https://api.github.com";

/** One decoded answer. */
interface Reply {
    status: number;
    body: any;
    headers: Headers;
}

/** Longest GitHub message that is shown to people. */
const MAX_MESSAGE = 200;

/** Talks to one repository with one token. */
export class GitHubProvider implements RepoProvider {
    private blobCache = new Map<string, string>();

    /** `repo` is "owner/name"; `branch` the branch to read and write (empty: use the repository's default branch). */
    constructor(private repo: string, private token: string, private branch: string, private base: string = API_BASE) { }

    /** The branch in use (set after repoInfo when it was not given). */
    branchName(): string {
        return this.branch;
    }

    /** Sends a request. Network failures become GitStoreError("network"). */
    private async send(method: string, path: string, body?: unknown): Promise<Reply> {
        const headers: { [k: string]: string } = { Authorization: "Bearer " + this.token, Accept: "application/vnd.github+json" };
        if (body !== undefined) headers["Content-Type"] = "application/json";
        let res: Response;
        try {
            // redirect "manual": the endpoints used here never redirect; a redirect means the repository was renamed or moved
            res = await fetch(this.base + path, { method, headers, cache: "no-store", redirect: "manual", body: body === undefined ? undefined : JSON.stringify(body) });
        } catch (e) {
            throw new GitStoreError("network", "No connection to GitHub. Nothing was changed.");
        }
        if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
            throw new GitStoreError("notfound", "The repository was renamed or moved. Connect again with its new name (Repository, Disconnect, then connect).", 301);
        }
        let parsed: any = null;
        try { parsed = await res.json(); } catch (e) { /* no JSON body */ }
        return { status: res.status, body: parsed, headers: res.headers };
    }

    /** The GitHub message of an error answer, cut and redacted. */
    private messageOf(r: Reply): string {
        const m = r.body && typeof r.body.message === "string" ? r.body.message : "";
        return redact(m, this.token).slice(0, MAX_MESSAGE);
    }

    /** Turns a failed answer into a GitStoreError with plain English text. */
    private failure(r: Reply): GitStoreError {
        const msg = this.messageOf(r);
        const s = r.status;
        if (s === 401) return new GitStoreError("auth", "GitHub does not accept the token (wrong, expired or revoked). Create a new token and connect again.", s);
        if ((s === 403 || s === 429) && r.headers.get("x-ratelimit-remaining") === "0") {
            const reset = Number(r.headers.get("x-ratelimit-reset"));
            const at = reset ? " Try again after " + new Date(reset * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) + "." : "";
            return new GitStoreError("ratelimit", "GitHub's request limit is used up." + at, s);
        }
        if (s === 403) return new GitStoreError("forbidden", "GitHub refused: the token may only read, or this repository is not selected for it. Needed: Contents - Read and write." + (msg ? " (" + msg + ")" : ""), s);
        if (s === 404) return new GitStoreError("notfound", "Repository not found, or the token has no access to it.", s);
        if (s >= 500) return new GitStoreError("server", `GitHub is not working right now (${s}). Nothing was changed; try again later.`, s);
        return new GitStoreError("invalid", `GitHub answered ${s}` + (msg ? ": " + msg : "") + ".", s);
    }

    /** GET that must succeed (200). */
    private async get(path: string): Promise<any> {
        const r = await this.send("GET", path);
        if (r.status !== 200) throw this.failure(r);
        return r.body;
    }

    async repoInfo(): Promise<RepoInfo> {
        const b = await this.get(`/repos/${this.repo}`);
        if (!this.branch) this.branch = String(b.default_branch || "main");
        return {
            fullName: String(b.full_name || this.repo),
            private: b.private === true,
            archived: b.archived === true,
            defaultBranch: String(b.default_branch || "main"),
            canPush: b.permissions && typeof b.permissions.push === "boolean" ? b.permissions.push : undefined
        };
    }

    async reachesOtherRepos(): Promise<boolean> {
        const r = await this.send("GET", "/user/repos?per_page=2");
        return r.status === 200 && Array.isArray(r.body) && r.body.length > 1;
    }

    async snapshot(): Promise<Snapshot> {
        if (!this.branch) await this.repoInfo();
        const ref = await this.send("GET", `/repos/${this.repo}/git/ref/heads/${encodeURIComponent(this.branch)}`);
        if (ref.status === 409) return { head: null, rootTree: null, nodes: [] };       // empty repository
        if (ref.status === 404) {
            await this.repoInfo();                                                       // a missing repository is reported as that, not as a branch
            throw new GitStoreError("notfound", `The branch "${this.branch.slice(0, 60)}" was not found in the repository.`, 404);
        }
        if (ref.status !== 200) throw this.failure(ref);
        const head = String(ref.body.object.sha);
        const commit = await this.get(`/repos/${this.repo}/git/commits/${head}`);
        const rootTree = String(commit.tree.sha);
        const root = await this.get(`/repos/${this.repo}/git/trees/${rootTree}`);
        const entry = (root.tree as any[]).find(e => e.path === PREFIX.slice(0, -1));
        if (!entry) return { head, rootTree, nodes: [] };                                // no espblocks folder yet = empty
        if (entry.type !== "tree") throw new GitStoreError("invalid", "The repository has a file named espblocks. The studio needs a folder of that name.");
        const sub = await this.get(`/repos/${this.repo}/git/trees/${entry.sha}?recursive=1`);
        if (sub.truncated) throw new GitStoreError("invalid", "The espblocks folder is too large to read.");
        const nodes: RemoteNode[] = (sub.tree as any[]).map(e => ({ path: String(e.path), type: e.type === "tree" ? "tree" : "blob", mode: String(e.mode), sha: String(e.sha), size: typeof e.size === "number" ? e.size : undefined }));
        return { head, rootTree, nodes };
    }

    async readBlob(sha: string): Promise<string> {
        if (!/^[0-9a-f]{40}$/.test(sha)) throw new GitStoreError("invalid", "Invalid object name.");
        const cached = this.blobCache.get(sha);
        if (cached !== undefined) return cached;
        const b = await this.get(`/repos/${this.repo}/git/blobs/${sha}`);
        if (b.encoding !== "base64") throw new GitStoreError("invalid", "A file has an unsupported encoding.");
        const bin = atob(String(b.content).replace(/\s/g, ""));
        const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
        let text: string;
        try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch (e) { throw new GitStoreError("invalid", "A file is not valid UTF-8 text."); }
        if (text.indexOf("\u0000") >= 0) throw new GitStoreError("invalid", "A file is not a text file.");
        this.blobCache.set(sha, text);
        return text;
    }

    async bootstrap(path: string, content: string, message: string): Promise<void> {
        assertOwnPath(path);
        const bytes = new TextEncoder().encode(content);
        let bin = "";
        bytes.forEach(b => { bin += String.fromCharCode(b); });
        const url = `/repos/${this.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}`;
        const r = await this.send("PUT", url, { message, content: btoa(bin) });
        if (r.status !== 201 && r.status !== 200) throw this.failure(r);
    }

    async commit(base: Snapshot, changes: Change[], message: string): Promise<string> {
        if (!base.head || !base.rootTree) throw new GitStoreError("empty", "The repository is empty.");
        for (const c of changes) {                                                        // the write guard, before any request
            assertOwnPath(c.path);
            if (c.folder) {
                if (c.content !== null) throw new GitStoreError("unsafe", "Refused: a folder can only be deleted.");
                assertOwnFolder(c.path);                                                  // exactly one project folder, nothing else
            }
        }
        const tree = changes.map(c => c.content === null
            ? { path: c.path, mode: c.folder ? "040000" : "100644", type: c.folder ? "tree" : "blob", sha: null }
            : { path: c.path, mode: "100644", type: "blob", content: c.content });
        const t = await this.send("POST", `/repos/${this.repo}/git/trees`, { base_tree: base.rootTree, tree });
        if (t.status === 422 && /BadObjectState|does not exist/i.test(this.messageOf(t))) throw new GitStoreError("moved", "The repository changed meanwhile.", 422);
        if (t.status !== 201) throw this.failure(t);
        const c = await this.send("POST", `/repos/${this.repo}/git/commits`, { message, tree: t.body.sha, parents: [base.head] });
        if (c.status !== 201) throw this.failure(c);
        const ref = await this.send("PATCH", `/repos/${this.repo}/git/refs/heads/${encodeURIComponent(this.branch)}`, { sha: c.body.sha, force: false });
        if (ref.status === 200) return String(c.body.sha);
        const msg = this.messageOf(ref);
        if (ref.status === 422 && /fast forward/i.test(msg)) throw new GitStoreError("moved", "The repository changed meanwhile.", 422);
        if (ref.status === 403 || ref.status === 422) throw new GitStoreError("refused", "GitHub did not accept the change" + (msg ? ": " + msg : "") + ". The branch may be protected.", ref.status);
        throw this.failure(ref);
    }
}
