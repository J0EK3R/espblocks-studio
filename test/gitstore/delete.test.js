// delete.test.js - deleting a project folder in the repository (GitService.deleteProject, provider.assertOwnFolder) against the fake
// GitHub server: the one-commit layout, every refusal before a request, every failure case (gone, changed, moved, read-only,
// archived, public, offline, expired token, server error, double call) and that nothing else in the repository is touched.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { setup, TOKEN } = require("./harness");
const { GitStoreError } = require("../../built/editor/gitstore/provider");
const { deleteTargetOf } = require("../../built/editor/gitstore/service");

/** Runs a test body with a server that is stopped afterwards. */
const withServer = (opts, body) => async () => { const s = await setup(opts); try { await body(s); } finally { await s.stop(); } };
/** Everything below the repository root as { path: blob sha } (the whole tree, for before / after comparisons). */
const tree = fake => fake.blobShas();
/** Paths of a tree that are NOT inside `folder`. */
const without = (t, folder) => Object.fromEntries(Object.entries(t).filter(([p]) => !p.startsWith(`espblocks/${folder}/`)));
const uuid = n => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;

/** Uploads a project from a device and returns what a delete needs: id, folder, target (from a fresh read). */
async function stored(d, name, extra) {
    const id = d.work.add(name, extra);
    await d.service.sync(id);
    await d.service.refresh();
    const remote = d.service.remoteOf(id);
    return { id, folder: remote.folder, target: deleteTargetOf(remote), remote };
}
/** Number of POST requests to the Git Data API (any write attempt) in the fake's log. */
const writes = fake => fake.log.filter(r => r.method !== "GET").length;

test("delete: ONE commit removes exactly the folder of the project; every other file keeps its blob sha", withServer({}, async ({ fake, device }) => {
    fake.commitFiles({ "bc2/data.json": "{}", "docs/guide.md": "# guide\n" }, "other app");
    const d = device();
    const keep = await stored(d, "Keep me");
    const gone = await stored(d, "Delete me");
    const before = tree(fake);
    const n = fake.history.length;
    assert.ok(Object.keys(before).some(p => p.startsWith(`espblocks/${gone.folder}/`)));
    const out = await d.service.deleteProject(gone.target);
    assert.equal(out.kind, "deleted");
    assert.equal(fake.history.length, n + 1, "exactly one commit");
    assert.equal(fake.commits.get(fake.head).message, 'Delete project "Delete me" (iotbit)');
    assert.deepEqual(tree(fake), without(before, gone.folder), "the rest of the tree is byte-identical");
    assert.ok(Object.keys(tree(fake)).some(p => p.startsWith(`espblocks/${keep.folder}/`)));
    // the request that did it: one tree entry, sha null, the folder; the ref moved without force
    const post = fake.log.filter(r => r.method === "POST" && r.path.endsWith("/git/trees")).pop();
    assert.deepEqual(JSON.parse(post.body).tree, [{ path: `espblocks/${gone.folder}`, mode: "040000", type: "tree", sha: null }]);
    assert.equal(JSON.parse(fake.log.filter(r => r.method === "PATCH").pop().body).force, false);
    // the service state: no stale entry, the local copy is "removed from the repository"
    assert.ok(!d.service.listing.projects.some(p => p.folder === gone.folder));
    assert.equal(d.service.remoteOf(gone.id), undefined);
    assert.equal(await d.service.stateOf(gone.id), "removed");
    assert.equal(await d.service.stateOf(keep.id), "uptodate");
    assert.ok(d.work.projects.has(gone.id), "the service never touches the local project");
}));

test("delete: the last project leaves the marker and readme; a folder without marker removes espblocks and the repository still reads", withServer({}, async ({ fake, device }) => {
    const d = device();
    const only = await stored(d, "Only one");
    await d.service.deleteProject(only.target);
    assert.deepEqual(Object.keys(tree(fake)).filter(p => p.startsWith("espblocks/")).sort(), ["espblocks/README.md", "espblocks/espblocks.json"]);
    assert.deepEqual((await d.service.refresh()).projects, []);
    // a hand-made espblocks folder with a single project and no marker
    const f2 = "hand-" + "00000001";
    fake.commitFiles({ [`espblocks/${f2}/espblocks-project.json`]: JSON.stringify({ format: 1, id: uuid(1), name: "Hand", board: "iotbit", target: "espblocks", editor: "blocksprj" }), [`espblocks/${f2}/main.ts`]: "" }, "hand made");
    fake.commitFiles({ "espblocks/espblocks.json": null, "espblocks/README.md": null }, "no marker");
    const list = await d.service.refresh();
    assert.equal((await d.service.deleteProject(deleteTargetOf(list.projects[0]))).kind, "deleted");
    assert.ok(!Object.keys(tree(fake)).some(p => p.startsWith("espblocks")), "the espblocks folder went with its last content");
    assert.deepEqual((await d.service.refresh()).projects, []);
}));

test("delete: an empty, odd or foreign path is refused BEFORE any request", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    const n = fake.log.length;
    const t = a.target;
    const bad = [
        { ...t, folder: "" }, { ...t, folder: "." }, { ...t, folder: ".." }, { ...t, folder: "../x" }, { ...t, folder: "a/b" }, { ...t, folder: `${t.folder}/main.ts` },
        { ...t, folder: "espblocks.json" }, { ...t, folder: "README.md" }, { ...t, folder: "/etc" }, { ...t, folder: "x\\y" }, { ...t, folder: `${t.folder}/` },
        { ...t, folder: undefined }, { ...t, folder: 5 }, { ...t, repoId: "not-an-id" }, { ...t, treeSha: "abc" }, { ...t, treeSha: undefined }, null
    ];
    for (const b of bad) await assert.rejects(d.service.deleteProject(b), e => e instanceof GitStoreError && e.kind === "unsafe", JSON.stringify(b));
    assert.equal(fake.log.length, n, "not a single request was sent");
    // the provider itself refuses every folder delete that is not exactly espblocks/<one project folder>
    const snap = await d.provider.snapshot();
    const m = fake.log.length;
    for (const path of ["espblocks", "espblocks/", "", "other/x", "bc2", "espblocks/a/b", "espblocks/espblocks.json", "espblocks/README.md", "espblocks/../bc2", "espblocks//x", "espblocks/.git"]) {
        await assert.rejects(d.provider.commit(snap, [{ path, content: null, folder: true }], "x"), e => e instanceof GitStoreError && e.kind === "unsafe", path);
    }
    await assert.rejects(d.provider.commit(snap, [{ path: `espblocks/${t.folder}`, content: "x", folder: true }], "x"), e => e.kind === "unsafe");
    assert.equal(fake.log.length, m, "the provider sent nothing either");
    assert.ok(fake.files()[`espblocks/${t.folder}/main.ts`] !== undefined);
}));

test("delete: a project with a problem or without an id has no target", withServer({}, async ({ fake, device }) => {
    fake.commitFiles({ "espblocks/damaged-00000001/espblocks-project.json": "{ nope", "espblocks/damaged-00000001/main.ts": "", "espblocks/odd-00000002/readme.txt": "x" }, "bad ones");
    const d = device();
    const list = await d.service.refresh();
    assert.equal(list.projects.length, 2);
    for (const p of list.projects) { assert.ok(p.problem); assert.equal(deleteTargetOf(p), null); }
}));

test("delete: the folder is already gone -> done in the repository, no commit, no error", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    const other = device();                                                  // another device removes it first
    await other.service.refresh();
    assert.equal((await other.service.deleteProject(a.target)).kind, "deleted");
    const n = fake.history.length;
    const logged = fake.log.length;
    const out = await d.service.deleteProject(a.target);
    assert.equal(out.kind, "gone");
    assert.equal(fake.history.length, n, "no commit");
    assert.equal(fake.log.slice(logged).filter(r => r.method !== "GET").length, 0, "no write request at all");
    assert.ok(!d.service.listing.projects.some(p => p.folder === a.folder));
}));

test("delete: an empty repository counts as gone", withServer({ empty: true }, async ({ fake, device }) => {
    const d = device();
    const out = await d.service.deleteProject({ folder: "ghost-00000001", repoId: uuid(7), treeSha: "0".repeat(40) });
    assert.equal(out.kind, "gone");
    assert.equal(fake.head, null);
}));

test("delete: the folder changed since the question was shown (another device) -> nothing deleted", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    fake.commitFiles({ [`espblocks/${a.folder}/main.ts`]: "// changed on another device\n" }, "other device");
    const head = fake.head;
    const out = await d.service.deleteProject(a.target);
    assert.equal(out.kind, "changed");
    assert.equal(fake.head, head, "no commit");
    assert.equal(fake.files()[`espblocks/${a.folder}/main.ts`], "// changed on another device\n");
    // asked again with fresh data: the new target deletes
    await d.service.refresh();
    const fresh = deleteTargetOf(d.service.remoteOf(a.id) || d.service.listing.projects.find(p => p.folder === a.folder));
    assert.notEqual(fresh.treeSha, a.target.treeSha);
    assert.equal((await d.service.deleteProject(fresh)).kind, "deleted");
}));

test("delete: a file added to or removed from the folder counts as changed", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    fake.commitFiles({ [`espblocks/${a.folder}/extra.ts`]: "// new\n" }, "add");
    assert.equal((await d.service.deleteProject(a.target)).kind, "changed");
    assert.ok(fake.files()[`espblocks/${a.folder}/extra.ts`] !== undefined);
}));

test("delete: the folder now holds ANOTHER project -> nothing deleted", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    const files = Object.keys(fake.files()).filter(p => p.startsWith(`espblocks/${a.folder}/`));
    const swap = {};
    for (const p of files) swap[p] = null;
    fake.commitFiles(swap, "remove");
    fake.commitFiles({ [`espblocks/${a.folder}/espblocks-project.json`]: JSON.stringify({ format: 1, id: uuid(9), name: "Intruder", board: "iotbit", target: "espblocks", editor: "blocksprj" }), [`espblocks/${a.folder}/main.ts`]: "" }, "other project");
    const head = fake.head;
    assert.equal((await d.service.deleteProject(a.target)).kind, "changed");
    assert.equal(fake.head, head);
    assert.ok(fake.files()[`espblocks/${a.folder}/main.ts`] !== undefined);
}));

test("delete: a folder that became damaged is not deleted", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    fake.commitFiles({ [`espblocks/${a.folder}/espblocks-project.json`]: "{ broken" }, "damage");
    const head = fake.head;
    assert.equal((await d.service.deleteProject(a.target)).kind, "changed");
    assert.equal(fake.head, head);
}));

test("delete: the branch moved by someone else's commit elsewhere -> retried silently, deleted, the other commit survives", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    const b = await stored(d, "Beta");
    fake.beforePatch = async () => { fake.commitFiles({ "bc2/other.json": "{\"x\":1}", [`espblocks/${b.folder}/main.ts`]: "// edited elsewhere\n" }, "somebody else"); };
    const out = await d.service.deleteProject(a.target);
    assert.equal(out.kind, "deleted");
    assert.ok(!Object.keys(fake.files()).some(p => p.startsWith(`espblocks/${a.folder}/`)));
    assert.equal(fake.files()["bc2/other.json"], "{\"x\":1}", "the commit of the other client is kept");
    assert.equal(fake.files()[`espblocks/${b.folder}/main.ts`], "// edited elsewhere\n", "the other project is untouched");
    assert.equal(fake.commits.get(fake.head).message, 'Delete project "Alpha" (iotbit)');
}));

test("delete: the branch moved AND this folder changed -> not deleted, the new content stays", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    fake.beforePatch = async () => { fake.commitFiles({ [`espblocks/${a.folder}/main.ts`]: "// edited in the meantime\n" }, "another device"); };
    const out = await d.service.deleteProject(a.target);
    assert.equal(out.kind, "changed");
    assert.equal(fake.files()[`espblocks/${a.folder}/main.ts`], "// edited in the meantime\n");
}));

test("delete: the branch moved AND someone deleted the same folder -> gone, no second commit", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    const names = Object.keys(fake.files()).filter(p => p.startsWith(`espblocks/${a.folder}/`));
    fake.beforePatch = async () => { fake.commitFiles(Object.fromEntries(names.map(p => [p, null])), "deleted elsewhere"); };
    const out = await d.service.deleteProject(a.target);
    assert.equal(out.kind, "gone");
    assert.equal(fake.commits.get(fake.head).message, "deleted elsewhere");
}));

test("delete: a branch that keeps moving gives up after a few rounds and deletes nothing", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    let n = 0;
    const origRoute = fake.route.bind(fake);
    fake.route = async (req, res, method, sub, body, tok) => {              // every ref update finds a new head
        if (method === "PATCH" && /\/git\/refs\//.test(sub)) fake.commitFiles({ [`bc2/n${n++}.json`]: "{}" }, "busy " + n);
        return origRoute(req, res, method, sub, body, tok);
    };
    await assert.rejects(d.service.deleteProject(a.target), e => e instanceof GitStoreError && e.kind === "moved");
    assert.ok(fake.files()[`espblocks/${a.folder}/main.ts`] !== undefined);
}));

test("delete: a token that can only read (permissions say so) -> clear error, no write request", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    fake.addToken("github_pat_READONLY_not_real_0123456789", { write: false });
    const ro = device("github_pat_READONLY_not_real_0123456789");
    const n = writes(fake);
    await assert.rejects(ro.service.deleteProject(a.target), e => e.kind === "forbidden" && /cannot write|may only read/.test(e.message));
    assert.equal(writes(fake), n);
    assert.ok(fake.files()[`espblocks/${a.folder}/main.ts`] !== undefined);
}));

test("delete: GitHub refuses the write (403 although permissions looked fine) -> forbidden, nothing changed", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    const head = fake.head;
    fake.failOnce((m, p) => m === "POST" && p.endsWith("/git/trees"), 403, { message: "Resource not accessible by personal access token" });
    await assert.rejects(d.service.deleteProject(a.target), e => e.kind === "forbidden" && !e.message.includes(TOKEN));
    assert.equal(fake.head, head);
}));

test("delete: an archived repository is refused before any write", withServer({ archived: true }, async ({ fake, device }) => {
    const d = device();
    fake.archived = false;                                                   // uploading is refused in an archived repository, so store first
    const b = await stored(d, "Beta");
    fake.archived = true;
    const n = writes(fake);
    await assert.rejects(d.service.deleteProject(b.target), e => e.kind === "refused" && /archived/.test(e.message));
    assert.equal(writes(fake), n);
}));

test("delete: a PUBLIC repository works (the history stays public, the dialog says so)", withServer({ isPrivate: false }, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    assert.equal(d.service.info.private, false);
    assert.equal((await d.service.deleteProject(a.target)).kind, "deleted");
    assert.ok(!Object.keys(fake.files()).some(p => p.startsWith(`espblocks/${a.folder}/`)));
}));

test("delete: offline -> network error, nothing changed; an expired token -> auth error", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    const head = fake.head;
    fake.offline = true;
    await assert.rejects(d.service.deleteProject(a.target), e => e.kind === "network");
    fake.offline = false;
    assert.equal(fake.head, head);
    const stale = device("github_pat_REVOKED_not_real");
    await assert.rejects(stale.service.deleteProject(a.target), e => e.kind === "auth" && /token/i.test(e.message));
    assert.equal(fake.head, head);
    // and it still works afterwards
    assert.equal((await d.service.deleteProject(a.target)).kind, "deleted");
}));

test("delete: a server error before the ref moved leaves everything as it was; a retry works", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    const head = fake.head;
    fake.failOnce((m, p) => m === "PATCH" && /\/git\/refs\//.test(p), 500, { message: "boom" });
    await assert.rejects(d.service.deleteProject(a.target), e => e.kind === "server");
    assert.equal(fake.head, head);
    assert.ok(fake.files()[`espblocks/${a.folder}/main.ts`] !== undefined);
    assert.equal((await d.service.deleteProject(a.target)).kind, "deleted");
}));

test("delete: two calls at once make one commit (the second finds the folder gone)", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    const n = fake.history.length;
    const [x, y] = await Promise.all([d.service.deleteProject(a.target), d.service.deleteProject(a.target)]);
    assert.deepEqual([x.kind, y.kind].sort(), ["deleted", "gone"]);
    assert.equal(fake.history.length, n + 1);
}));

test("delete: the token never appears in a request body or a commit message", withServer({}, async ({ fake, device }) => {
    const d = device();
    const a = await stored(d, "Alpha");
    await d.service.deleteProject(a.target);
    for (const r of fake.log) { assert.ok(!r.path.includes(TOKEN)); assert.ok(!r.body.includes(TOKEN)); }
    for (const c of fake.commits.values()) assert.ok(!c.message.includes(TOKEN));
}));
