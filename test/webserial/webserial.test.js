// webserial.test.js - RawRepl and Uploader against the real MicroPython unix port.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { ProcessTransport, SilentTransport } = require("./helpers");
const { RawRepl, RawReplError } = require("../../built/editor/webserial/rawrepl");
const { Uploader, MAIN_PY, programHeader } = require("../../built/editor/webserial/uploader");
const { lintPython } = require("../../built/editor/webserial/lint");
const { makeZip, crc32 } = require("../../built/editor/webserial/zip");
const { buildBundle } = require("../../scripts/build-runtime-bundle");

/** Creates a temp dir that becomes the board's "filesystem root". */
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "espbits-")); }

test("raw repl: exec returns stdout", async () => {
    const t = new ProcessTransport(tmp());
    const repl = new RawRepl(t);
    await repl.enter();
    const r = await repl.exec("print(6 * 7)");
    assert.equal(r.stdout.trim(), "42");
    await repl.leave();
    await t.close();
});

test("raw repl: python errors are reported with the traceback", async () => {
    const t = new ProcessTransport(tmp());
    const repl = new RawRepl(t);
    await repl.enter();
    await assert.rejects(repl.exec("1/0"), e => e instanceof RawReplError && /ZeroDivisionError/.test(e.stderr));
    // the session stays usable after an error frame
    assert.equal((await repl.exec("print('ok')")).stdout.trim(), "ok");
    await t.close();
});

test("raw repl: enter times out on a silent board", async () => {
    const repl = new RawRepl(new SilentTransport(), 300);
    await assert.rejects(repl.enter(), /timeout/);
});

test("writeFile: chunked base64 transfer is verified by sha256", async () => {
    const dir = tmp();
    const t = new ProcessTransport(dir);
    const repl = new RawRepl(t);
    await repl.enter();
    const data = new Uint8Array(1000).map((_, i) => (i * 7) & 255);   // not text, spans several chunks
    const sha = crypto.createHash("sha256").update(data).digest("hex");
    await repl.writeFile(path.join(dir, "blob.bin"), data, sha);
    assert.deepEqual(new Uint8Array(fs.readFileSync(path.join(dir, "blob.bin"))), data);
    await assert.rejects(repl.writeFile(path.join(dir, "bad.bin"), data, "00".repeat(32)), /verify failed/);
    await t.close();
});

test("uploader: installs runtime + program, then skips the runtime when the hash matches", async () => {
    const dir = tmp();
    const bundle = buildBundle();
    const logs = [];
    const run = async (python) => {
        const t = new ProcessTransport(dir);
        await new Uploader(new RawRepl(t), dir, m => logs.push(m)).upload(python, "iotbit", bundle);
        await t.close();
    };
    await run("basic.show_string('hi')\n");
    for (const rel of Object.keys(bundle.files)) {
        assert.equal(fs.readFileSync(path.join(dir, "lib/espbits", rel), "utf8"), bundle.files[rel]);
    }
    assert.equal(fs.readFileSync(path.join(dir, "lib/espbits/VERSION"), "utf8"), bundle.version);
    assert.equal(fs.readFileSync(path.join(dir, "program.py"), "utf8"), programHeader("iotbit") + "basic.show_string('hi')\n");
    assert.equal(fs.readFileSync(path.join(dir, "main.py"), "utf8"), MAIN_PY);

    logs.length = 0;
    const runtimeMtime = fs.statSync(path.join(dir, "lib/espbits/boot.py")).mtimeMs;
    await run("basic.show_string('second')\n");
    assert.ok(logs.includes("runtime is up to date"), logs.join("\n"));
    assert.equal(fs.statSync(path.join(dir, "lib/espbits/boot.py")).mtimeMs, runtimeMtime);
    assert.match(fs.readFileSync(path.join(dir, "program.py"), "utf8"), /second/);
});

test("uploader: a changed runtime version triggers a re-install", async () => {
    const dir = tmp();
    const bundle = buildBundle();
    const t1 = new ProcessTransport(dir);
    await new Uploader(new RawRepl(t1), dir).upload("pass\n", "iotbit", bundle);
    await t1.close();
    const newer = { version: "next", files: { ...bundle.files, "boot.py": bundle.files["boot.py"] + "# changed\n" } };
    const t2 = new ProcessTransport(dir);
    await new Uploader(new RawRepl(t2), dir).upload("pass\n", "iotbit", newer);
    await t2.close();
    assert.match(fs.readFileSync(path.join(dir, "lib/espbits/boot.py"), "utf8"), /# changed/);
    assert.equal(fs.readFileSync(path.join(dir, "lib/espbits/VERSION"), "utf8"), "next");
});

test("lint: flags string/array methods the runtime cannot run", () => {
    const issues = lintPython("a = s.char_at(1)\nb = 'x.char_at(' + t\nlist2.remove_at(0)\nbasic.show_string(a)\n");
    assert.deepEqual(issues.map(i => [i.line, i.method]), [[1, "char_at"], [3, "remove_at"]]);
});

test("zip: archive is valid and contains the files", () => {
    const zip = makeZip({ "program.py": "print(1)\n", "lib/espbits/boot.py": "# boot\n" });
    const file = path.join(tmp(), "t.zip");
    fs.writeFileSync(file, zip);
    const { execFileSync } = require("child_process");
    const out = execFileSync("python3", ["-I", "-c",
        "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(sorted(z.namelist()), z.read('program.py'))", file]).toString();
    assert.match(out, /program.py/);
    assert.match(out, /print\(1\)/);
    assert.equal(crc32(new TextEncoder().encode("123456789")), 0xCBF43926);   // standard CRC-32 check value
});

test("a failing abort() does not replace the error of the failed upload", async () => {
    const { Uploader: Up } = require("../../built/editor/webserial/uploader");
    const store = { begin: async () => { }, abort: async () => { throw new Error("abort failed"); }, finish: async () => { throw new Error("finish failed"); } };
    await assert.rejects(new Up(store, "", () => { }).session(async () => { throw new Error("work failed"); }), /work failed/);
    await assert.rejects(new Up(store, "", () => { }).session(async () => { }), /finish failed/);
});
