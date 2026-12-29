// service.test.js - the storage logic (editor/gitstore/service.ts + github.ts) against the fake GitHub server: layout of the
// commits, states, conflicts, races, aborted uploads, hostile content, foreign files, token hygiene.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { setup, TOKEN } = require("./harness");
const { GitStoreError } = require("../../built/editor/gitstore/provider");
const { GitService } = require("../../built/editor/gitstore/service");

/** Runs a test body with a server that is stopped afterwards. */
const withServer = (opts, body) => async () => { const s = await setup(opts); try { await body(s); } finally { await s.stop(); } };
const commitsOf = fake => fake.history.length;

test("first upload to an empty repository: marker commit, then ONE project commit with the layout of the plan", withServer({ empty: true }, async ({ fake, device }) => {
    const d = device();
    const id = d.work.add("My Robot", {}, "foxbit");
    const out = await d.service.sync(id);
    assert.equal(out.kind, "uploaded");
    assert.equal(commitsOf(fake), 2, "bootstrap + project");
    const files = fake.files();
    const folder = Object.keys(files).find(p => p.endsWith("/espblocks-project.json")).split("/")[1];
    assert.match(folder, /^my-robot-[0-9a-f]{8}$/);
    assert.deepEqual(Object.keys(files).sort(), [
        "espblocks/README.md", "espblocks/espblocks.json",
        `espblocks/${folder}/README.md`, `espblocks/${folder}/_locales/{0}-strings.json`, `espblocks/${folder}/espblocks-project.json`,
        `espblocks/${folder}/main.blocks`, `espblocks/${folder}/main.ts`, `espblocks/${folder}/pxt.json`
    ].sort());
    const meta = JSON.parse(files[`espblocks/${folder}/espblocks-project.json`]);
    assert.deepEqual([meta.name, meta.board, meta.editor, meta.format], ["My Robot", "foxbit", "blocksprj", 1]);
    assert.equal(files[`espblocks/${folder}/main.ts`], d.work.projects.get(id).files["main.ts"]);
    assert.equal(fake.commits.get(fake.head).message, 'Add project "My Robot" (foxbit)');
    assert.equal(await d.service.stateOf(id), "uptodate");
}));

test("an upload into a non-empty repository is exactly one commit; foreign files keep their blob shas through every operation", withServer({}, async ({ fake, device }) => {
    fake.commitFiles({ "bc2/data.json": "{\"x\":1}", "docs/guide.md": "# guide\n", ".github/workflows/ci.yml": "name: ci\n" }, "other app");
    const foreign = () => { const s = fake.blobShas(); return JSON.stringify(Object.keys(s).filter(p => !p.startsWith("espblocks/")).sort().map(p => [p, s[p]])); };
    const before = foreign();
    const d = device();
    const id = d.work.add("Alpha");
    const n = commitsOf(fake);
    await d.service.sync(id);
    assert.equal(commitsOf(fake), n + 1);
    d.work.edit(id, "main.ts", "// changed\n");
    assert.equal(await d.service.stateOf(id), "local");
    assert.equal((await d.service.sync(id)).kind, "uploaded");
    assert.equal(commitsOf(fake), n + 2);
    assert.equal(fake.commits.get(fake.head).message, 'Update project "Alpha" (iotbit)');
    d.work.projects.get(id).files["extra.ts"] = "x";
    delete d.work.projects.get(id).files["README.md"];
    await d.service.sync(id);
    assert.equal(foreign(), before, "files of other apps are untouched");
    assert.ok(!("espblocks/" + d.map.get(id).folder + "/README.md" in fake.files()), "a removed file is removed in the repository");
    // every request wrote only below espblocks/
    for (const r of fake.log.filter(r => r.method === "POST" && r.path.endsWith("/git/trees"))) for (const e of JSON.parse(r.body).tree) assert.ok(e.path.startsWith("espblocks/"), e.path);
}));

test("an unchanged project does nothing (no commit), also after a restart with the same repository", withServer({}, async ({ fake, device }) => {
    const d = device();
    const id = d.work.add("Same");
    await d.service.sync(id);
    const n = commitsOf(fake);
    assert.equal((await d.service.sync(id)).kind, "uptodate");
    assert.equal(commitsOf(fake), n);
    const again = new GitService(d.work, d.provider, d.map, d.prompts);   // a new service object (restart), same device storage
    assert.equal(await again.stateOf(id), "unknown", "not read yet");
    await again.refresh();
    assert.equal(await again.stateOf(id), "uptodate");
}));

test("second device: lists, opens, board selected, state up to date, edit there and update here", withServer({}, async ({ fake, device }) => {
    const a = device();
    const id = a.work.add("Shared", { "main.ts": "// v1 \u00e4\u00f6 \u{1F600}\r\n" }, "webbitv2");
    await a.service.sync(id);
    const b = device();
    const list = await b.service.refresh();
    assert.equal(list.projects.length, 1);
    assert.deepEqual([list.projects[0].name, list.projects[0].board, list.projects[0].problem], ["Shared", "webbitv2", undefined]);
    const opened = await b.service.openRemote(list.projects[0].folder);
    assert.equal(opened.kind, "installed");
    assert.equal(b.work.board(), "webbitv2");
    const copy = b.work.projects.get(opened.headerId);
    assert.equal(copy.files["main.ts"], "// v1 \u00e4\u00f6 \u{1F600}\r\n", "byte-exact");
    assert.equal(await b.service.stateOf(opened.headerId), "uptodate");
    b.work.edit(opened.headerId, "main.ts", "// v2\n");
    assert.equal((await b.service.sync(opened.headerId)).kind, "uploaded");
    assert.equal(await a.service.stateOf(id), "uptodate", "device A has not looked yet");
    await a.service.refresh();
    assert.equal(await a.service.stateOf(id), "remote");
    a.prompts.update = false;
    assert.equal((await a.service.sync(id)).kind, "cancelled");
    assert.equal(a.work.projects.get(id).files["main.ts"], "// v1 \u00e4\u00f6 \u{1F600}\r\n", "declined: nothing replaced");
    a.prompts.update = true;
    assert.equal((await a.service.sync(id)).kind, "updated");
    assert.equal(a.work.projects.get(id).files["main.ts"], "// v2\n");
    assert.equal(await a.service.stateOf(id), "uptodate");
    // opening again on B finds the linked project instead of installing a second one
    const again = await b.service.openRemote(list.projects[0].folder);
    assert.equal(again.headerId, opened.headerId);
    assert.equal(b.work.projects.size, 1);
}));

test("two projects with the same name get different folders and stay apart", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = d.work.add("Robot"), b = d.work.add("Robot", { "main.ts": "// other\n" });
    await d.service.sync(a);
    await d.service.sync(b);
    assert.notEqual(d.map.get(a).folder, d.map.get(b).folder);
    assert.notEqual(d.map.get(a).repoId, d.map.get(b).repoId);
    const list = await device().service.refresh();
    assert.equal(list.projects.length, 2);
}));

test("conflict: both changed -> asked; cancel keeps everything; each choice loses nothing", withServer({}, async ({ fake, device }) => {
    const setupConflict = async () => {
        const a = device(), b = device();
        const id = a.work.add("Clash");
        await a.service.sync(id);
        const list = await b.service.refresh();
        const bid = (await b.service.openRemote(a.map.get(id).folder)).headerId;
        a.work.edit(id, "main.ts", "// from A\n");
        await a.service.sync(id);
        b.work.edit(bid, "main.ts", "// from B\n");
        return { a, b, id, bid, folder: a.map.get(id).folder };
    };
    // cancel
    let c = await setupConflict();
    let n = commitsOf(fake);
    assert.equal((await c.b.service.sync(c.bid)).kind, "cancelled");
    assert.deepEqual(c.b.prompts.asked.pop(), ["conflict", "Clash"]);
    assert.equal(commitsOf(fake), n);
    assert.equal(c.b.work.projects.get(c.bid).files["main.ts"], "// from B\n");
    // take the repository one: the local version is copied first
    c.b.prompts.conflict = "remote";
    const out = await c.b.service.sync(c.bid);
    assert.equal(out.kind, "updated");
    assert.equal(c.b.work.projects.get(c.bid).files["main.ts"], "// from A\n");
    const backup = [...c.b.work.projects.values()].find(p => p.name === "Clash (before update)");
    assert.equal(backup.files["main.ts"], "// from B\n");
    assert.equal(commitsOf(fake), n, "no commit");
    assert.equal(await c.b.service.stateOf(c.bid), "uptodate");
    // take the local one: the repository version stays in the history
    c = await setupConflict();
    c.b.prompts.conflict = "local";
    n = commitsOf(fake);
    const head = fake.head;
    assert.equal((await c.b.service.sync(c.bid)).kind, "uploaded");
    assert.equal(commitsOf(fake), n + 1);
    assert.equal(fake.files()[`espblocks/${c.folder}/main.ts`], "// from B\n");
    assert.equal(fake.files(head)[`espblocks/${c.folder}/main.ts`], "// from A\n", "the old version is in the history");
    // keep both: copy of the repository version + upload of the local one
    c = await setupConflict();
    c.b.prompts.conflict = "both";
    assert.equal((await c.b.service.sync(c.bid)).kind, "uploaded");
    const copy = [...c.b.work.projects.values()].find(p => p.name === "Clash (repository)");
    assert.equal(copy.files["main.ts"], "// from A\n");
    assert.equal(fake.files()[`espblocks/${c.folder}/main.ts`], "// from B\n");
    const copyId = [...c.b.work.projects].find(([, p]) => p === copy)[0];
    assert.equal(c.b.map.get(copyId), undefined, "the copy is not linked");
}));

test("race: a commit by another app below its own prefix is retried silently", withServer({}, async ({ fake, device }) => {
    const d = device();
    const id = d.work.add("Racer");
    fake.beforePatch = async () => { fake.commitFiles({ "bc2/log.txt": "another app" }, "bc2"); };
    const out = await d.service.sync(id);
    assert.equal(out.kind, "uploaded");
    assert.equal(d.prompts.asked.length, 0, "no dialog");
    assert.equal(fake.files()["bc2/log.txt"], "another app");
    assert.ok(Object.keys(fake.files()).some(p => p.endsWith("/main.ts")));
    // the failed first attempt left no stray ref: the history is linear
    assert.equal(fake.history.length, new Set(fake.history).size);
}));

test("race: a commit by another device in the SAME project leads to the conflict question, nothing is overwritten", withServer({}, async ({ fake, device }) => {
    const a = device(), b = device();
    const id = a.work.add("Same spot");
    await a.service.sync(id);
    const list = await b.service.refresh();
    const bid = (await b.service.openRemote(list.projects[0].folder)).headerId;
    const folder = a.map.get(id).folder;
    a.work.edit(id, "main.ts", "// mine\n");
    // after A read the repository but before its PATCH, B uploads its edit
    b.work.edit(bid, "main.ts", "// theirs\n");
    fake.beforePatch = async () => { await b.service.sync(bid); };
    a.prompts.conflict = "cancel";
    const out = await a.service.sync(id);
    assert.equal(out.kind, "cancelled");
    assert.deepEqual(a.prompts.asked.pop(), ["conflict", "Same spot"]);
    assert.equal(fake.files()[`espblocks/${folder}/main.ts`], "// theirs\n", "their version is still there");
    assert.equal(a.work.projects.get(id).files["main.ts"], "// mine\n");
}));

test("aborted upload (server error before the ref is moved): repository and link unchanged, a retry works", withServer({}, async ({ fake, device }) => {
    const d = device();
    const id = d.work.add("Fragile");
    await d.service.sync(id);
    d.work.edit(id, "main.ts", "// second\n");
    const head = fake.head, link = JSON.stringify(d.map.get(id));
    fake.failOnce((m, p) => m === "PATCH", 500, { message: "boom" });
    await assert.rejects(d.service.sync(id), e => e instanceof GitStoreError && e.kind === "server");
    assert.equal(fake.head, head);
    assert.equal(JSON.stringify(d.map.get(id)), link);
    assert.equal(await d.service.stateOf(id), "local");
    assert.equal((await d.service.sync(id)).kind, "uploaded");
    assert.equal(fake.files()[`espblocks/${d.map.get(id).folder}/main.ts`], "// second\n");
    // the same for a failure at the tree step
    d.work.edit(id, "main.ts", "// third\n");
    fake.failOnce((m, p) => p.endsWith("/git/trees") && m === "POST", 502);
    await assert.rejects(d.service.sync(id));
    assert.equal(await d.service.stateOf(id), "local");
}));

test("offline: a clear error, the local project is untouched, nothing was changed", withServer({}, async ({ fake, device }) => {
    const d = device();
    const id = d.work.add("Offline");
    const files = JSON.stringify(d.work.projects.get(id).files);
    fake.offline = true;
    await assert.rejects(d.service.sync(id), e => e.kind === "network" && /No connection to GitHub\. Nothing was changed\./.test(e.message));
    assert.equal(JSON.stringify(d.work.projects.get(id).files), files);
    assert.equal(d.map.get(id), undefined);
    fake.offline = false;
    assert.equal((await d.service.sync(id)).kind, "uploaded");
}));

test("errors of GitHub are explained in plain English and never contain the token", withServer({}, async ({ fake, device }) => {
    const bad = device("github_pat_WRONGWRONG");
    const id = bad.work.add("X");
    await assert.rejects(bad.service.sync(id), e => e.kind === "auth" && /does not accept the token/.test(e.message) && !e.message.includes("WRONGWRONG"));
    // read-only token
    fake.addToken("github_pat_READONLY", { write: false });
    const ro = device("github_pat_READONLY");
    const rid = ro.work.add("Y");
    await assert.rejects(ro.service.sync(rid), e => e.kind === "forbidden" && /Contents - Read and write/.test(e.message));
    // a token for another repository: 404
    fake.addToken("github_pat_OTHER", { repos: ["x/y"] });
    await assert.rejects(device("github_pat_OTHER").service.refresh(), e => e.kind === "notfound" && /not found, or the token has no access/.test(e.message));
    // rate limit
    fake.failOnce(() => true, 403, { message: "API rate limit exceeded for github_pat_LEAKYLEAKYLEAKY" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600) });
    await assert.rejects(device().service.refresh(), e => e.kind === "ratelimit" && /request limit/.test(e.message) && !/LEAKY/.test(e.message));
    // GitHub's message is shown but redacted
    fake.failOnce(() => true, 418, { message: "teapot github_pat_LEAKYLEAKYLEAKY" });
    await assert.rejects(device().service.refresh(), e => e.kind === "invalid" && /teapot \*\*\*/.test(e.message));
}));

test("a stale ref (read returns the previous head) never breaks a write: the non-fast-forward is retried", withServer({}, async ({ fake, device }) => {
    const d = device();
    const id = d.work.add("Stale");
    await d.service.sync(id);
    fake.commitFiles({ "bc2/x": "1" }, "other");
    d.work.edit(id, "main.ts", "// after stale\n");
    fake.staleRefOnce = true;
    assert.equal((await d.service.sync(id)).kind, "uploaded");
    assert.equal(fake.files()[`espblocks/${d.map.get(id).folder}/main.ts`], "// after stale\n");
    assert.equal(fake.files()["bc2/x"], "1");
}));

test("secrets: private repository asks (cancel = no commit, 'do not ask again' is remembered), public repository blocks", withServer({}, async ({ fake, device }) => {
    const d = device();
    const id = d.work.add("Wifi", { "main.ts": 'wifi.connect("Home", "hunter2")\n' });
    d.prompts.secrets = { go: false, skipAsk: false };
    const n = commitsOf(fake);
    assert.equal((await d.service.sync(id)).kind, "cancelled");
    assert.equal(commitsOf(fake), n);
    assert.deepEqual(d.prompts.asked.pop(), ["secrets", "Wifi", 1]);
    d.prompts.secrets = { go: true, skipAsk: true };
    assert.equal((await d.service.sync(id)).kind, "uploaded");
    assert.equal(d.map.get(id).skipSecretAsk, true);
    d.work.edit(id, "main.ts", 'wifi.connect("Home", "hunter3")\n');
    d.prompts.asked.length = 0;
    await d.service.sync(id);
    assert.equal(d.prompts.asked.length, 0, "not asked again for this project");
    // public repository: blocked, also with go:true
    fake.isPrivate = false;
    const e = device();
    const eid = e.work.add("Wifi2", { "main.ts": 'wifi.connect("Home", "hunter2")\n' });
    const n2 = commitsOf(fake);
    await assert.rejects(e.service.sync(eid), err => err.kind === "refused" && /public/.test(err.message) && /main\.ts line 1/.test(err.message) && !/hunter2/.test(err.message));
    assert.equal(commitsOf(fake), n2);
    assert.equal(e.prompts.asked.length, 0);
    // a public repository without secrets uploads
    const f = device();
    assert.equal((await f.service.sync(f.work.add("Clean"))).kind, "uploaded");
}));

test("limits and refusals: archived repository, too large project, read-only permission field", withServer({}, async ({ fake, device }) => {
    const d = device();
    const big = d.work.add("Big", { "huge.ts": "x".repeat(1024 * 1024 + 1) });
    await assert.rejects(d.service.sync(big), e => e.kind === "refused" && /larger than 1 MB/.test(e.message));
    fake.archived = true;
    await assert.rejects(d.service.sync(d.work.add("Arch")), e => /archived/.test(e.message));
}));

test("the folder was removed from the repository: asked; store again re-creates it, forget unlinks", withServer({}, async ({ fake, device }) => {
    const d = device();
    const id = d.work.add("Gone");
    await d.service.sync(id);
    const folder = d.map.get(id).folder;
    fake.commitFiles(Object.fromEntries(Object.keys(fake.files()).filter(p => p.startsWith(`espblocks/${folder}/`)).map(p => [p, null])), "someone deleted it");
    await d.service.refresh();
    assert.equal(await d.service.stateOf(id), "removed");
    assert.equal((await d.service.sync(id)).kind, "cancelled");
    d.prompts.removed = "again";
    assert.equal((await d.service.sync(id)).kind, "uploaded");
    assert.ok(fake.files()[`espblocks/${folder}/main.ts`]);
    fake.commitFiles(Object.fromEntries(Object.keys(fake.files()).filter(p => p.startsWith(`espblocks/${folder}/`)).map(p => [p, null])), "again");
    d.prompts.removed = "forget";
    assert.equal((await d.service.sync(id)).kind, "unlinked");
    assert.equal(d.map.get(id), undefined);
    assert.ok(d.work.projects.has(id), "the local project stays");
}));

test("hostile repository: traversal, symlink, submodule, script names, github: dependencies, HTML names", withServer({}, async ({ fake, device }) => {
    const good = (name, extra = {}) => ({ "pxt.json": JSON.stringify({ name, dependencies: { core: "*", evil: "github:foo/bar" } }), "main.ts": "", ...extra });
    const meta = (id, name) => JSON.stringify({ format: 1, id, name, board: "<img src=x onerror=alert(1)>", target: "espblocks", editor: "blocksprj" });
    const put = (folder, files, id, name) => { for (const [p, c] of Object.entries({ ...files, "espblocks-project.json": meta(id, name) })) fake.commitFiles({ [`espblocks/${folder}/${p}`]: c }, "x"); };
    put("ok-11111111", good("x", { "page.html": "<script>alert(1)</script>" }), "11111111-1111-4111-8111-111111111111", "<img src=x onerror=alert(1)>");
    put("trav-22222222", { "../evil.ts": "x", "pxt.json": "{}" }, "22222222-2222-4222-8222-222222222222", "Trav");
    put("dup-33333333", good("d"), "11111111-1111-4111-8111-111111111111", "Dup");
    // a symlink and a submodule entry written with raw modes
    const base = fake.commits.get(fake.head).tree;
    const link = fake.storeBlob(Buffer.from("../../etc/passwd"));
    const tree = fake.applyEntries(base, [{ path: "espblocks/sym-44444444/l", mode: "120000", sha: link }, { path: "espblocks/sym-44444444/espblocks-project.json", content: meta("44444444-4444-4444-8444-444444444444", "Sym") }]);
    fake.makeCommit(tree, [fake.head], "symlink", true);
    put("bad-55555555", { "pxt.json": "{}" }, "not-a-uuid", "Bad");
    put("new-66666666", { "pxt.json": "{}" }, "66666666-6666-4666-8666-666666666666", "N");
    fake.commitFiles({ "espblocks/new-66666666/espblocks-project.json": JSON.stringify({ format: 99, id: "66666666-6666-4666-8666-666666666666", name: "N" }) }, "newer");
    const d = device();
    const list = await d.service.refresh();
    const by = f => list.projects.find(p => p.folder === f);
    assert.equal(by("ok-11111111").problem, "Duplicate project id (two folders share one).");
    assert.equal(by("dup-33333333").problem, "Duplicate project id (two folders share one).");
    assert.match(by("trav-22222222").problem, /Unsupported/);
    assert.match(by("sym-44444444").problem, /link or a submodule/);
    assert.match(by("bad-55555555").problem, /no valid id/);
    assert.match(by("new-66666666").problem, /newer version/);
    for (const f of ["ok-11111111", "trav-22222222", "sym-44444444", "bad-55555555", "new-66666666"]) await assert.rejects(d.service.openRemote(f), GitStoreError, f);
    assert.equal(d.work.projects.size, 0, "nothing installed");
    // a clean one with a hostile dependency and name
    fake.commitFiles({ "espblocks/ok-11111111/espblocks-project.json": null, "espblocks/dup-33333333/espblocks-project.json": null, "espblocks/dup-33333333/pxt.json": null, "espblocks/dup-33333333/main.ts": null }, "tidy");
    fake.commitFiles({ "espblocks/ok-11111111/espblocks-project.json": meta("11111111-1111-4111-8111-111111111111", "<img src=x onerror=alert(1)>") }, "meta");
    const out = await d.service.openRemote("ok-11111111");
    assert.equal(out.kind, "installed");
    assert.deepEqual(out.dropped, ["evil: github:foo/bar"]);
    const p = d.work.projects.get(out.headerId);
    assert.equal(p.name, "<img src=x onerror=alert(1)>", "stored as text (the UI shows it as text)");
    assert.equal(JSON.parse(p.files["pxt.json"]).dependencies.evil, undefined);
    assert.equal(d.work.board(), "iotbit", "an unknown board is ignored");
}));

test("the token travels only in the Authorization header, never in URLs or bodies; commit messages and files are free of it", withServer({}, async ({ fake, device }) => {
    const d = device();
    const id = d.work.add("Token check", { "main.ts": 'wifi.connect("a", "")\n' });
    await d.service.sync(id);
    d.work.edit(id, "main.ts", "// x\n");
    await d.service.sync(id);
    await device().service.refresh();
    assert.ok(fake.log.length > 10);
    for (const r of fake.log) {
        assert.ok(!r.path.includes("TESTTOKEN"), r.path);
        assert.ok(!(r.body || "").includes("TESTTOKEN"), r.path);
        assert.equal(r.headers.authorization, "Bearer " + TOKEN);
        assert.ok(!r.path.includes("access_token"));
    }
    for (const c of fake.commits.values()) assert.ok(!c.message.includes("TESTTOKEN"));
    for (const t of Object.values(fake.files())) assert.ok(!t.includes("TESTTOKEN"));
}));

test("two taps at once run one after the other (no duplicate project in the repository)", withServer({}, async ({ fake, device }) => {
    const d = device();
    const id = d.work.add("Twice");
    const [a, b] = await Promise.all([d.service.sync(id), d.service.sync(id)]);
    assert.deepEqual([a.kind, b.kind].sort(), ["uploaded", "uptodate"]);
    assert.equal((await device().service.refresh()).projects.length, 1);
}));

test("links of projects deleted on the device are dropped on refresh; a deleted project can be opened again from the repository", withServer({}, async ({ fake, device }) => {
    const d = device();
    const id = d.work.add("Dropped");
    await d.service.sync(id);
    d.work.add("Other");
    d.work.projects.delete(id);
    const list = await d.service.refresh();
    assert.deepEqual(d.map.ids(), []);
    // an empty project list may only mean "not loaded yet": the link is kept, but never trusted when opening
    const e = device();
    const eid = e.work.add("Lonely");
    await e.service.sync(eid);
    e.work.projects.delete(eid);
    await e.service.refresh();
    assert.deepEqual(e.map.ids(), [eid]);
    assert.equal((await e.service.openRemote(e.map.get(eid).folder)).kind, "installed");
    assert.equal(e.work.projects.size, 1);
    assert.equal(e.map.get(eid), undefined, "the stale link was dropped");
    const out = await d.service.openRemote(list.projects[0].folder);
    assert.equal(out.kind, "installed");
    assert.equal(d.work.projects.size, 2);
    assert.equal(await d.service.stateOf(out.headerId), "uptodate");
}));

test("provider: a path outside espblocks/ is refused before any request is sent", withServer({}, async ({ fake, device }) => {
    const d = device();
    const snap = await d.provider.snapshot();
    const n = fake.log.length;
    for (const p of ["README.md", "bc2/x", "espblocks/../README.md"]) {
        await assert.rejects(d.provider.commit(snap, [{ path: p, content: "x" }], "m"), e => e.kind === "unsafe");
        await assert.rejects(d.provider.commit(snap, [{ path: p, content: null }], "m"), e => e.kind === "unsafe");
    }
    await assert.rejects(d.provider.bootstrap("README.md", "x", "m"), e => e.kind === "unsafe");
    assert.equal(fake.log.length, n);
}));

test("connect checks: public flag, archived flag, permissions field, token reach, empty repository snapshot", withServer({ empty: true, isPrivate: false }, async ({ fake, device }) => {
    const d = device();
    const info = await d.provider.repoInfo();
    assert.deepEqual([info.private, info.archived, info.canPush, info.defaultBranch], [false, false, true, "main"]);
    assert.equal((await d.provider.snapshot()).head, null);
    assert.equal(await d.provider.reachesOtherRepos(), false);
    fake.extraRepos = 2;
    assert.equal(await d.provider.reachesOtherRepos(), true);
    fake.addToken("github_pat_RO", { write: false });
    const ro = device("github_pat_RO");
    assert.equal((await ro.provider.repoInfo()).canPush, false);
}));

test("size caps come from the tree listing: an oversized file or project is refused before any blob is downloaded", withServer({}, async ({ fake, device }) => {
    const meta = { "espblocks-project.json": JSON.stringify({ format: 1, id: "11111111-1111-4111-8111-111111111111", name: "Big", board: "iotbit", target: "espblocks", editor: "blocksprj" }), "pxt.json": "{}" };
    for (const [p, c] of Object.entries({ ...meta, "huge.ts": "x".repeat(1024 * 1024 + 1) })) fake.commitFiles({ [`espblocks/big-11111111/${p}`]: c }, "seed");
    for (const [p, c] of Object.entries({ "espblocks-project.json": "x".repeat(20000) })) fake.commitFiles({ [`espblocks/meta-22222222/${p}`]: c }, "seed");
    const d = device();
    const n = fake.log.length;
    const list = await d.service.refresh();
    assert.match(list.projects.find(p => p.folder === "big-11111111").problem, /larger than 1 MB/);
    assert.match(list.projects.find(p => p.folder === "meta-22222222").problem, /too large/);
    assert.equal(fake.log.slice(n).filter(r => r.path.includes("/git/blobs/")).length, 0, "no blob was read");
    await assert.rejects(d.service.openRemote("big-11111111"), GitStoreError);
}));

test("a BOM at the start of a file survives the download byte-exact", withServer({}, async ({ fake, device }) => {
    const a = device();
    const id = a.work.add("Bom", { "main.ts": "\ufeff// with bom\r\n" });
    await a.service.sync(id);
    const b = device();
    const list = await b.service.refresh();
    const out = await b.service.openRemote(list.projects[0].folder);
    assert.equal(b.work.projects.get(out.headerId).files["main.ts"], "\ufeff// with bom\r\n");
    assert.equal(await b.service.stateOf(out.headerId), "uptodate");
}));

test("a renamed or moved repository (redirect) is explained, the redirect is not followed", withServer({}, async ({ fake, device }) => {
    fake.failOnce(() => true, 301, { message: "Moved Permanently" }, { location: "https://api.github.com/repositories/1" });
    await assert.rejects(device().service.refresh(), e => e.kind === "notfound" && /renamed or moved/.test(e.message));
}));

test("the live public flag is kept after every read", withServer({}, async ({ fake, device }) => {
    const d = device();
    await d.service.refresh();
    assert.equal(d.service.info.private, true);
    fake.isPrivate = false;
    await d.service.refresh();
    assert.equal(d.service.info.private, false);
}));

test("the conflict question names files that exist only in the repository folder", withServer({}, async ({ fake, device }) => {
    const a = device(), b = device();
    const id = a.work.add("Notes");
    await a.service.sync(id);
    const folder = a.map.get(id).folder;
    const bid = (await b.service.openRemote(folder)).headerId;
    fake.commitFiles({ [`espblocks/${folder}/NOTES.md`]: "added by someone", [`espblocks/${folder}/main.ts`]: "// theirs\n" }, "extra file");
    b.work.edit(bid, "main.ts", "// mine\n");
    await b.service.sync(bid);
    assert.deepEqual(b.prompts.onlyRemote, ["NOTES.md"]);
}));

test("a folder that now holds ANOTHER project is never written into: treated as removed, stored again as a new project", withServer({}, async ({ fake, device }) => {
    const a = device();
    const id = a.work.add("Mine");
    await a.service.sync(id);
    const link = a.map.get(id);
    // someone replaces the metadata of the folder: it carries another id now
    fake.commitFiles({ [`espblocks/${link.folder}/espblocks-project.json`]: JSON.stringify({ format: 1, id: "99999999-9999-4999-8999-999999999999", name: "Other", board: "iotbit", target: "espblocks", editor: "blocksprj" }, null, 2) + "\n" }, "other project");
    await a.service.refresh();
    assert.equal(await a.service.stateOf(id), "removed");
    a.work.edit(id, "main.ts", "// changed\n");
    a.prompts.removed = "again";
    const before = fake.files()[`espblocks/${link.folder}/main.ts`];
    const out = await a.service.sync(id);
    assert.equal(out.kind, "uploaded");
    assert.equal(fake.files()[`espblocks/${link.folder}/main.ts`], before, "the other project's folder was not touched");
    assert.notEqual(a.map.get(id).folder, link.folder);
    assert.notEqual(a.map.get(id).repoId, link.repoId);
}));
