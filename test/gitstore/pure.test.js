// pure.test.js - the pure logic of the repository storage (editor/gitstore): git hashes, layout, sanitising, states, secret scan,
// token handling, the write guard. No network, no browser.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const G = require("../../built/editor/gitstore/gitobjects");
const L = require("../../built/editor/gitstore/layout");
const S = require("../../built/editor/gitstore/sanitize");
const ST = require("../../built/editor/gitstore/state");
const SE = require("../../built/editor/gitstore/secrets");
const T = require("../../built/editor/gitstore/token-store");
const P = require("../../built/editor/gitstore/provider");
const M = require("../../built/editor/gitstore/sync-map");

/** Real git as the oracle: the sha git computes for a folder with these files. */
function gitFolderSha(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gs-git-"));
    const git = (...a) => execFileSync("git", a, { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } }).toString().trim();
    try {
        git("init", "-q");
        for (const [p, c] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(dir, "f", p)), { recursive: true });
            fs.writeFileSync(path.join(dir, "f", p), c, "utf8");
        }
        git("add", "-A");
        return git("rev-parse", git("write-tree") + ":f");
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("git object hashes: known values", async () => {
    assert.equal(await G.blobSha(""), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
    assert.equal(await G.blobSha("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");
    assert.equal(await G.folderTreeSha({}), "4b825dc642cb6eb9a060e54bf8d69288fbee4904");
});

test("git object hashes: folder trees equal what git computes (umlauts, emoji, BOM, CRLF, sub-folders, sort order)", async () => {
    const cases = [
        { "main.ts": "basic.forever(() => {})\n", "pxt.json": '{"name":"x"}\n' },
        { "a.txt": "Gr\u00fc\u00dfe \u{1F600}\n", "b.txt": "\ufeffbom\r\n", "c.txt": "no newline", "d.txt": "mixed\r\nlf\n" },
        { "_locales/{0}-strings.json": "{}\n", "_locales/{0}-jsdoc-strings.json": "{}\n", "main.blocks": "<xml/>" },
        // git sorts a folder as "name/": foo-x < foo.txt < foo/
        { "foo": "file\n", "foo-x": "1\n", "foo.txt": "2\n" },
        { "foo/inner.txt": "1\n", "foo-x": "1\n", "foo.txt": "2\n" },
        { "z/a/b.txt": "deep\n", "z/a.txt": "x\n", "z.txt": "y\n" }
    ];
    for (const files of cases) assert.equal(await G.folderTreeSha(files), gitFolderSha(files), JSON.stringify(Object.keys(files)));
});

test("slugs: umlauts, emoji, traversal, empty, long, same names differ by id", () => {
    assert.equal(L.slugOf("My Robot 2"), "my-robot-2");
    assert.equal(L.slugOf("Gr\u00fc\u00dfe M\u00e4rz"), "gruesse-maerz");
    assert.equal(L.slugOf("caf\u00e9"), "cafe");
    assert.equal(L.slugOf("../../etc/passwd"), "etc-passwd");
    assert.equal(L.slugOf("\u{1F600}\u{1F916}"), "project");
    assert.equal(L.slugOf(""), "project");
    assert.equal(L.slugOf("a/b\\c:d.e"), "a-b-c-d-e");
    assert.ok(L.slugOf("x".repeat(200)).length <= 40);
    assert.equal(L.slugOf("-- --"), "project");
    const a = L.folderName("Robot", "11111111-1111-4111-8111-111111111111");
    const b = L.folderName("Robot", "22222222-2222-4222-8222-222222222222");
    assert.notEqual(a, b);
    assert.equal(a, "robot-11111111");
});

test("metadata: fixed byte-exact form, round trip, unknown format, damaged", () => {
    const meta = L.makeMeta("11111111-1111-4111-8111-111111111111", "  Robot \u00e4  ", "foxbit", "blocksprj");
    const text = L.serializeMeta(meta);
    assert.equal(text, '{\n  "format": 1,\n  "id": "11111111-1111-4111-8111-111111111111",\n  "name": "Robot \u00e4",\n  "board": "foxbit",\n  "target": "espblocks",\n  "editor": "blocksprj"\n}\n');
    const back = L.parseMeta(text);
    assert.equal(back.ok, true);
    assert.deepEqual(back.meta, meta);
    assert.equal(L.parseMeta(text.replace('"format": 1', '"format": 2')).newer, true);
    assert.equal(L.parseMeta("{").ok, false);
    assert.equal(L.parseMeta("[]").ok, false);
    assert.equal(L.parseMeta(text.replace(/"id": "[^"]*"/, '"id": "nope"')).ok, false);
    // an unknown board is not trusted
    assert.equal(L.parseMeta(text.replace("foxbit", "<img>")).meta.board, "");
    assert.equal(L.makeMeta("11111111-1111-4111-8111-111111111111", "x", "<b>", "x").board, "iotbit");
    // names are cut and stripped of control characters
    assert.equal(L.cleanName("a\u0000b\nc"), "a b c");
    assert.equal(L.cleanName("x".repeat(500)).length, 80);
});

test("path rules: PXT's own names pass, traversal and odd names do not", () => {
    for (const ok of ["main.ts", "pxt.json", "_locales/{0}-strings.json", "README.md", "a-b_c.d"]) assert.equal(L.badProjectPath(ok), null, ok);
    for (const bad of ["", "../x", "a/../b", "/abs", "a\\b", ".git/config", "a/.git", "a/b/c", "sp ace.ts", "x".repeat(101), "\u00e4.ts", ".", "..", "a//b"]) assert.notEqual(L.badProjectPath(bad), null, JSON.stringify(bad));
});

test("local limits: size, count, binary, reserved name", () => {
    assert.equal(L.checkLocalFiles({ "main.ts": "x", "pxt.json": "{}" }), null);
    assert.match(L.checkLocalFiles({ "a.bin": "a\u0000b" }), /not a text file/);
    assert.match(L.checkLocalFiles({ "big.ts": "x".repeat(1024 * 1024 + 1) }), /larger than 1 MB/);
    const six = {};
    for (let i = 0; i < 6; i++) six["f" + i + ".ts"] = "x".repeat(900 * 1024);
    assert.match(L.checkLocalFiles(six), /5 MB/);
    const many = {};
    for (let i = 0; i < 201; i++) many["f" + i + ".ts"] = "";
    assert.match(L.checkLocalFiles(many), /more than 200/);
    assert.match(L.checkLocalFiles({ [L.PROJECT_FILE]: "{}" }), /reserved/);
    assert.match(L.checkLocalFiles({ "../x": "" }), /cannot be stored/);
});

test("remote folders: symlinks, submodules, bad names, missing description are refused", () => {
    const ok = [{ path: "main.ts", mode: "100644", type: "blob" }, { path: L.PROJECT_FILE, mode: "100644", type: "blob" }, { path: "_locales", mode: "040000", type: "tree" }, { path: "_locales/{0}-strings.json", mode: "100644", type: "blob" }];
    assert.equal(L.checkRemoteFiles(ok), null);
    assert.match(L.checkRemoteFiles([...ok, { path: "link", mode: "120000", type: "blob" }]), /link or a submodule/);
    assert.match(L.checkRemoteFiles([...ok, { path: "sub", mode: "160000", type: "commit" }]), /link or a submodule/);
    assert.match(L.checkRemoteFiles([...ok, { path: "../evil", mode: "100644", type: "blob" }]), /Unsupported/);
    assert.match(L.checkRemoteFiles([...ok, { path: "a/b/c.ts", mode: "100644", type: "blob" }]), /Unsupported/);
    assert.match(L.checkRemoteFiles(ok.slice(0, 1)), /description is missing/);
    const many = Array.from({ length: 201 }, (_, i) => ({ path: "f" + i, mode: "100644", type: "blob" }));
    assert.match(L.checkRemoteFiles(many), /Too many/);
});

test("sanitize: only the studio's libraries stay, github: dependencies go, clean files are byte-exact", () => {
    const clean = '{\n    "name": "x",\n    "dependencies": {\n        "core": "*",\n        "hw": "*"\n    },\n    "files": ["main.ts"]\n}\n';
    const same = S.sanitizeProject({ "pxt.json": clean, "main.ts": "" });
    assert.equal(same.files["pxt.json"], clean);
    assert.deepEqual(same.dropped, []);
    const hostile = { "pxt.json": JSON.stringify({ name: "x", dependencies: { core: "*", evil: "github:foo/bar", iot: "https://evil.example/x", "hw---foxbit": "file:../../x", "__proto__x": "*" }, testDependencies: { a: "b" }, public: true }), "main.ts": "", "x.html": "<script>alert(1)</script>" };
    const out = S.sanitizeProject(hostile);
    const cfg = JSON.parse(out.files["pxt.json"]);
    assert.deepEqual(cfg.dependencies, { core: "*", iot: "*", "hw---foxbit": "*" });
    assert.equal(cfg.testDependencies, undefined);
    assert.equal(cfg.public, undefined);
    assert.equal(out.dropped.length, 2);
    assert.ok(out.dropped.some(d => d.startsWith("evil")));
    assert.deepEqual(out.warnings, ["x.html"]);
    assert.match(S.sanitizeProject({ "pxt.json": "{" }).error, /not valid JSON/);
    assert.match(S.sanitizeProject({ "main.ts": "" }).error, /no pxt.json/);
    assert.match(S.sanitizeProject({ "pxt.json": "[]" }).error, /not valid/);
    // the input object is not changed
    assert.equal(hostile["pxt.json"].includes("github:foo/bar"), true);
});

test("state table: every row", () => {
    const d = (mapped, local, base, remote, known = true) => ST.deriveState({ mapped, localTree: local, baseTree: base, remoteTree: remote, remoteKnown: known });
    assert.equal(d(false, "a", null, null), "notstored");
    assert.equal(d(true, "a", "a", "a"), "uptodate");
    assert.equal(d(true, "b", "a", "a"), "local");
    assert.equal(d(true, "a", "a", "c"), "remote");
    assert.equal(d(true, "b", "a", "b"), "uptodate");        // converged
    assert.equal(d(true, "b", "a", "c"), "conflict");
    assert.equal(d(true, "a", "a", null), "removed");
    assert.equal(d(true, "b", "a", null), "removed");
    assert.equal(d(true, "b", null, "c"), "conflict");       // unknown base = assume the worst
    assert.equal(d(true, "b", null, "b"), "uptodate");
    assert.equal(d(true, "a", "a", "a", false), "unknown");
    assert.equal(d(true, "b", "a", "a", false), "local");
    for (const s of ["notstored", "uptodate", "local", "remote", "conflict", "removed", "unknown"]) { assert.ok(ST.stateText(s)); assert.ok(ST.stateAction(s)); }
});

test("secret scan: the real blocks XML and the TS the editor wrote are found by place, never by value; usual variants too", () => {
    const real = { "main.blocks": fs.readFileSync(path.join(__dirname, "fixtures/wifi.main.blocks"), "utf8"), "main.ts": fs.readFileSync(path.join(__dirname, "fixtures/wifi.main.ts"), "utf8") };
    const hits = SE.scanSecrets(real);
    assert.deepEqual(hits.map(h => `${h.file}:${h.kind}`), ["main.blocks:WiFi password", "main.ts:WiFi password"]);
    // only the blocks file: the password input of the WiFi block alone is enough
    assert.equal(SE.scanSecrets({ "main.blocks": real["main.blocks"] }).length, 1);
    const text = JSON.stringify(hits) + SE.describeHits(hits);
    for (const secret of ["hunter2"]) assert.equal(text.includes(secret), false, secret);
    const found = src => SE.scanSecrets({ "main.ts": src }).length;
    for (const src of [
        'wifi.connect("Home", "hunter2")', "wifi.connect('Home','x1')", "wifi.connect(`Home`, `pw ${a}`)", 'wifi.connect(ssid, "hunter2")',
        'wifi.connect(\n    "Home",\n    "hunter2"\n)', 'wifi.connect("a", "hun" + "ter2")',
        'let wifiPassword = "x"', 'const WIFI_PASSWORD = "x"', "let wifi_password = 'x'", "let myToken = \"abc\"", "let MQTT_SECRET = `abc`", 'let apiKey = "k"', "let pw = \"x\"", "let psk = 'x'", 'password: "x"',
        "wifi_password = 'x'", 'token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789"'
    ]) assert.equal(found(src) > 0, true, src);
    // no false alarm: empty strings, a variable as password, words that only contain "pass", numbers, MQTT without credentials
    for (const src of ['wifi.connect("Open", "")', "wifi.connect(ssid, pw)", 'let password = ""', 'let passed = "yes"', 'let bypass = "x"', "let token = 5", 'let compass = "N"',
        'mqtt.connect("192.168.0.2", 1883, "id")', "let ssid = \"Home\"", "basic.showString(\"password\")", "let message = \"hello\""]) assert.equal(found(src), 0, src);
    // each place is reported once, the line is right
    assert.deepEqual(SE.scanSecrets({ "main.ts": 'let a = 1\n\nlet wifiPassword = "x"\n' }), [{ file: "main.ts", line: 3, kind: "password" }]);
    assert.match(SE.describeHits(SE.scanSecrets({ "main.ts": 'let secret = "x"' })), /main.ts line 1/);
});

test("token store: places, clear, redact, repo input", () => {
    const mem = () => { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m }; };
    const local = mem(), session = mem();
    const s = new T.ConnectionStore(local, session);
    assert.equal(s.settings(), null);
    s.save({ repo: "o/r", branch: "main", private: true, remember: false }, "github_pat_ABCDEF1234567890");
    assert.equal(local.m.has(T.TOKEN_KEY), false, "session only: never in localStorage");
    assert.equal(session.getItem(T.TOKEN_KEY), "github_pat_ABCDEF1234567890");
    assert.equal(s.token(), "github_pat_ABCDEF1234567890");
    assert.ok(!local.getItem(T.SETTINGS_KEY).includes("ABCDEF"));
    s.save({ repo: "o/r", branch: "main", private: true, remember: true }, "github_pat_ZZZZ12345678");
    assert.equal(session.m.has(T.TOKEN_KEY), false);
    assert.equal(s.token(), "github_pat_ZZZZ12345678");
    s.clear();
    assert.equal(s.token(), null);
    assert.equal(local.m.size, 0);
    // a session-only token is gone in a new session
    s.save({ repo: "o/r", branch: "main", private: true, remember: false }, "tok");
    assert.equal(new T.ConnectionStore(local, mem()).token(), null);
    // redaction
    assert.equal(T.redact("fail with secret-token-value inside", "secret-token-value"), "fail with *** inside");
    assert.equal(T.redact("x github_pat_11ABC_def y ghp_abcdef1234 z"), "x *** y *** z");
    assert.equal(T.redact("Authorization: Bearer abc.def-ghi"), "Authorization: ***");
    // repository input
    assert.equal(T.parseRepoInput(" owner/name "), "owner/name");
    assert.equal(T.parseRepoInput("https://github.com/owner/name.git"), "owner/name");
    assert.equal(T.parseRepoInput("https://github.com/owner/name/"), "owner/name");
    assert.equal(T.parseRepoInput("https://github.com/owner/name/tree/main"), "owner/name");
    for (const bad of ["", "owner", "owner/", "/name", "a/b/c", "o w/n", "../x", "o/.."]) assert.equal(T.parseRepoInput(bad), null, bad);
});

test("write guard: only paths below espblocks/ pass", () => {
    for (const ok of ["espblocks/espblocks.json", "espblocks/p-1234abcd/main.ts", "espblocks/p/_locales/{0}-strings.json"]) assert.doesNotThrow(() => P.assertOwnPath(ok), ok);
    for (const bad of ["README.md", "bc2/x", "espblocks", "espblocks/", "espblocks2/x", "Espblocks/x", "espblocks/../README.md", "espblocks/./x", "espblocks//x", "/espblocks/x", "espblocks\\x", "espblocks/x/", "other/espblocks/x", "espblocks/x\u0000", ".github/workflows/x.yml", ""]) {
        assert.throws(() => P.assertOwnPath(bad), e => e.kind === "unsafe", JSON.stringify(bad));
    }
});

test("sync map: persists, drops links of another repository, survives damage", () => {
    const mem = () => { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
    const st = mem();
    const a = new M.SyncMap(st);
    a.load("o/r");
    a.set("h1", { repoId: "r1", folder: "f1", board: "foxbit", baseTree: "t", baseCommit: "c", syncedAt: 5 });
    const b = new M.SyncMap(st);
    b.load("o/r");
    assert.equal(b.get("h1").folder, "f1");
    assert.equal(b.headerOf("r1"), "h1");
    b.load("o/other");
    assert.deepEqual(b.ids(), []);
    st.setItem(M.MAP_KEY, "{not json");
    b.load("o/r");
    assert.deepEqual(b.ids(), []);
});

test("canonical files: PXT's preferredEditor key is ignored, everything else stays byte-exact", () => {
    const plain = '{\n    "name": "x",\n    "files": ["main.ts"]\n}\n';
    const files = { "pxt.json": plain, "main.ts": "a" };
    assert.equal(L.canonicalFiles(files), files, "untouched object when nothing is to do");
    const opened = { "pxt.json": '{\n    "name": "x",\n    "files": [\n        "main.ts"\n    ],\n    "preferredEditor": "blocksprj"\n}\n', "main.ts": "a" };
    const c = L.canonicalFiles(opened);
    assert.deepEqual(JSON.parse(c["pxt.json"]), { name: "x", files: ["main.ts"] });
    assert.equal(c["main.ts"], "a");
    assert.equal(L.canonicalFiles({ "pxt.json": "{ not json preferredEditor" })["pxt.json"], "{ not json preferredEditor");
});

test("sync map: two tabs merge per entry, a storage that refuses writes keeps the links in memory and reports the failure", () => {
    const shared = new Map();
    const mem = () => ({ getItem: k => shared.has(k) ? shared.get(k) : null, setItem: (k, v) => shared.set(k, String(v)), removeItem: k => shared.delete(k) });
    const tabA = new M.SyncMap(mem()), tabB = new M.SyncMap(mem());
    tabA.load("o/r");
    tabB.load("o/r");
    tabA.set("h1", { repoId: "r1", folder: "f1", board: "", baseTree: "t", baseCommit: "c", syncedAt: 1 });
    tabB.set("h2", { repoId: "r2", folder: "f2", board: "", baseTree: "t", baseCommit: "c", syncedAt: 1 });
    assert.deepEqual(tabA.ids().sort(), ["h1", "h2"], "tab A sees tab B's link at once");
    tabB.remove("h2");
    assert.deepEqual(tabA.ids(), ["h1"], "and tab B's removal touched only its own entry");
    // a failing setItem
    let ok = true;
    const flaky = new M.SyncMap({ getItem: k => shared.get(k) ?? null, setItem: () => { if (!ok) throw new Error("quota"); }, removeItem: () => { } });
    ok = false;
    flaky.load("o/x");
    flaky.set("h9", { repoId: "r9", folder: "f9", board: "", baseTree: null, baseCommit: "", syncedAt: 1 });
    assert.equal(flaky.failed, true);
    assert.equal(flaky.get("h9").folder, "f9", "kept in memory");
    flaky.clearFailure();
    assert.equal(flaky.failed, false);
});
