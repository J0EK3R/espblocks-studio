// runtime-only.test.js - unit tests of the runtime-only install (task 250): Uploader.installRuntimeKeepingFiles against an
// in-memory file store. Covers the main.py backup rules, the write order (VERSION last) and an install cut off half way.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Uploader, MAIN_PY, isLauncher, isEmptyMain, RuntimeInstallError } = require("../../built/editor/webserial/uploader");

const BUNDLE = { version: "v2", files: { "boot.py": "B", "api.py": "A", "boards/iotbit.py": "I" } };

/** A FileStore on a Map; `failAfter` = number of writes after which every further write throws (a cable cut). */
function memStore(files = {}, opts = {}) {
    const fs = new Map(Object.entries(files));
    const writes = [];
    return {
        fs, writes,
        async begin() { }, async finish() { }, async abort() { },
        async mkdirs() { },
        async exists(p) { return fs.has(p); },
        async readText(p) { return fs.has(p) ? fs.get(p) : null; },
        async putText(p, t) {
            if (opts.failAfter !== undefined && writes.length >= opts.failAfter) throw new Error("cable pulled");
            if (opts.failPath && p === opts.failPath) throw new Error("disk full");
            writes.push(p);
            if (fs.get(p) === t) return false;
            fs.set(p, t);
            return true;
        }
    };
}

test("isLauncher recognises the launcher (also with comments / another alias) and nothing else; isEmptyMain only empty or comment-only files", () => {
    assert.equal(isLauncher(MAIN_PY), true);
    assert.equal(isLauncher("# start\nimport espbits.boot as b\nb.run()  # go\n"), true);
    assert.equal(isLauncher("import espbits.boot\nespbits.boot.run()\n"), false, "an unknown form is kept rather than guessed");
    assert.equal(isLauncher("import led\nled.on()\n"), false);
    assert.equal(isLauncher("import espbits.boot as boot\nboot.run()\nprint('mine')\nmore()\n"), false);
    assert.equal(isEmptyMain(""), true);
    assert.equal(isEmptyMain("# nothing\n\n   \n"), true);
    assert.equal(isEmptyMain("print('x')\n"), false);
});

test("no main.py: the launcher, the runtime and an empty program are written, VERSION is the last write", async () => {
    const s = memStore({ "/notes.txt": "keep" });
    const r = await new Uploader(s).installRuntimeKeepingFiles(BUNDLE, "foxbit");
    assert.equal(r.backup, null);
    assert.equal(s.fs.get("/main.py"), MAIN_PY);
    assert.match(s.fs.get("/program.py"), /use_board\("foxbit"\)/);
    assert.equal(s.fs.get("/lib/espbits/VERSION"), "v2");
    assert.equal(s.fs.get("/notes.txt"), "keep");
    assert.equal(s.writes[s.writes.length - 1], "/lib/espbits/VERSION");
    assert.ok(s.writes.indexOf("/main.py") < s.writes.indexOf("/lib/espbits/VERSION"));
});

test("an existing program.py, an earlier launcher and an empty main.py are kept or replaced without a backup", async () => {
    for (const main of [MAIN_PY, "import espbits.boot as boot\nboot.run()\n# old", "", "# default\n"]) {
        const s = memStore({ "/main.py": main, "/program.py": "MINE" });
        const r = await new Uploader(s).installRuntimeKeepingFiles(BUNDLE, "foxbit");
        assert.equal(r.backup, null, JSON.stringify(main));
        assert.equal(s.fs.get("/program.py"), "MINE");
        assert.equal(s.fs.get("/main.py"), MAIN_PY);
        assert.equal(s.fs.has("/main_backup.py"), false);
    }
});

test("a foreign main.py is copied to /main_backup.py first; a second one never overwrites the first backup", async () => {
    const s = memStore({ "/main.py": "print('mine')\n" });
    const r1 = await new Uploader(s).installRuntimeKeepingFiles(BUNDLE, "foxbit");
    assert.equal(r1.backup, "/main_backup.py");
    assert.equal(s.fs.get("/main_backup.py"), "print('mine')\n");
    assert.equal(s.fs.get("/main.py"), MAIN_PY);
    assert.equal(s.writes[0], "/main_backup.py", "the backup is the very first write");
    s.fs.set("/main.py", "print('other')\n");
    s.fs.set("/lib/espbits/VERSION", "old");
    const r2 = await new Uploader(s).installRuntimeKeepingFiles(BUNDLE, "foxbit");
    assert.equal(r2.backup, "/main_backup2.py");
    assert.equal(s.fs.get("/main_backup.py"), "print('mine')\n", "the first backup is intact");
    assert.equal(s.fs.get("/main_backup2.py"), "print('other')\n");
});

test("when the backup fails nothing else is written and main.py stays as it is", async () => {
    const s = memStore({ "/main.py": "print('mine')\n", "/program.py": "MINE" }, { failPath: "/main_backup.py" });
    const up = new Uploader(s);
    await assert.rejects(up.installRuntimeKeepingFiles(BUNDLE, "foxbit"), /disk full/);
    assert.deepEqual([...s.fs.keys()].sort(), ["/main.py", "/program.py"]);
    assert.equal(s.fs.get("/main.py"), "print('mine')\n");
});

test("a main.py that exists but cannot be read stops the install before any write", async () => {
    const s = memStore({ "/main.py": "x" });
    s.readText = async p => (p === "/main.py" ? null : s.fs.get(p) ?? null);
    const up = new Uploader(s);
    await assert.rejects(up.installRuntimeKeepingFiles(BUNDLE, "foxbit"), /cannot be read/);
    assert.equal(s.writes.length, 0);
    assert.equal(up.hasWritten, false);
});

test("an install cut off in the middle leaves no VERSION (offered again) and reports that writing had started", async () => {
    for (let cut = 1; cut <= 4; cut++) {
        const s = memStore({ "/program.py": "MINE" }, { failAfter: cut });
        const up = new Uploader(s);
        await assert.rejects(up.installRuntimeKeepingFiles(BUNDLE, "foxbit"), /cable pulled/);
        assert.equal(s.fs.has("/lib/espbits/VERSION"), false, `cut after ${cut} writes: VERSION absent`);
        assert.equal(up.hasWritten, true);
        assert.equal(s.fs.get("/program.py"), "MINE");
        // the next try finishes it
        s.writes.length = 0;
        delete s.failAfter;
        const again = memStore(Object.fromEntries(s.fs), {});
        await new Uploader(again).installRuntimeKeepingFiles(BUNDLE, "foxbit");
        assert.equal(again.fs.get("/lib/espbits/VERSION"), "v2");
    }
});

test("an older runtime stays 'old' when the update is cut off (its VERSION is only replaced at the very end)", async () => {
    const s = memStore({ "/lib/espbits/VERSION": "v1" }, { failAfter: 2 });
    await assert.rejects(new Uploader(s).installRuntimeKeepingFiles(BUNDLE, "foxbit"), /cable pulled/);
    assert.equal(s.fs.get("/lib/espbits/VERSION"), "v1");
});

test("RuntimeInstallError carries the phase", () => {
    assert.equal(new RuntimeInstallError("x", true).writing, true);
    assert.equal(new RuntimeInstallError("x", false).writing, false);
});
