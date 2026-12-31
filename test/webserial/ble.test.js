// ble.test.js - protocol.ts, BleLink, BleFileStore and the Uploader against the REAL board session
// (runtime/espbits/_bleproto.py in a child process) behind a fake Web Bluetooth device.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { fakeBluetooth: rawFake } = require("./ble_sim");
const P = require("../../built/editor/ble/protocol");
const { BleLink, BleError, requestBoard } = require("../../built/editor/ble/bletransport");
const { BleFileStore, authenticate } = require("../../built/editor/ble/blestore");
const { Uploader, MAIN_PY, programHeader } = require("../../built/editor/webserial/uploader");
const { buildBundle } = require("../../scripts/build-runtime-bundle");

/** Every fake device is registered here so that a failing test cannot leave board processes behind. */
const created = [];
function fakeBluetooth(flash, opts) {
    const f = rawFake(flash, opts);
    created.push(f.state);
    return f;
}
test.after(() => created.forEach(s => s.dispose()));

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "espbits-ble-"));
const sha = b => crypto.createHash("sha256").update(b).digest("hex");

/** Fresh flash dir + fake device + link (not yet connected) + store; `pins` are answered in order to prompts. */
function rig(opts = {}, pins = ["123456"]) {
    const flash = tmp();
    const { bluetooth, state } = fakeBluetooth(flash, opts);
    const prompts = [];
    const getPin = async (name, wrong) => { prompts.push([name, wrong]); return pins.length ? pins.shift() : null; };
    const make = async () => {
        const device = await requestBoard(bluetooth);
        const link = new BleLink(device, 8000);
        await link.connect();
        return link;
    };
    return { flash, state, prompts, getPin, make, dispose: () => state.dispose() };
}

test("protocol: frames, CRC-32 and HMAC vectors", async () => {
    assert.deepEqual(Array.from(P.encodeFrame(0x30)), [1, 0, 0x30]);
    const r = new P.FrameReader();
    const two = P.concat(P.encodeFrame(1, new Uint8Array([9])), P.encodeFrame(2));
    assert.equal(r.push(two.slice(0, 3)).length, 0);
    const got = r.push(two.slice(3));
    assert.deepEqual(got.map(f => [f.type, Array.from(f.payload)]), [[1, [9]], [2, []]]);
    r.push(new Uint8Array([0xff, 0xff, 1]));
    assert.ok(r.framingError);
    const d = P.dataPayload(5, new TextEncoder().encode("123456789"));
    assert.equal(P.readU32(d, 4), 0xCBF43926);       // same check value as the Python test
    const mac = await P.hmacSha256(new TextEncoder().encode("Jefe"), new TextEncoder().encode("what do ya want for nothing?"));
    assert.equal(P.toHex(mac), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");   // RFC 4231 case 2
    assert.equal(P.randomPin().length, 6);
    assert.equal(P.randomSalt().length, 32);
});

test("requestDevice filters on the ESPBlocks- name prefix and the upload service", async () => {
    const r = rig();
    await requestBoard(fakeBluetooth(r.flash).bluetooth);
    const { bluetooth, state } = fakeBluetooth(r.flash);
    await requestBoard(bluetooth);
    assert.deepEqual(state.lastRequest, { filters: [{ namePrefix: "ESPBlocks-" }], optionalServices: [P.SERVICE_UUID] });
});

test("hello + auth with the right PIN; the frames cross 20-byte notifications", async () => {
    const r = rig();
    const link = await r.make();
    const pin = await authenticate(link, r.getPin);
    assert.equal(pin, "123456");
    assert.equal(link.hello.board, "iotbit");
    assert.equal(link.hello.salt, "0a0b");
    assert.equal(link.hello.boardId, "a1b2c3d4e5f6", "the real board code reports the factory id as the 4th string");
    assert.equal(link.hello.maxFrame, 182);
    link.disconnect();
    r.dispose();
});

test("wrong PIN is rejected and asked again; five wrong PINs lock the board", async () => {
    const r = rig({}, ["000000", "111111", "123456"]);
    const link = await r.make();
    assert.equal(await authenticate(link, r.getPin), "123456");
    assert.deepEqual(r.prompts.map(p => p[1]), [false, true, true]);
    link.disconnect();
    const r2 = rig({}, ["1", "2", "3", "4", "5", "6"]);
    const link2 = await r2.make();
    await assert.rejects(authenticate(link2, r2.getPin), e => e instanceof BleError && /Too many wrong PINs/.test(e.message));
    const link3 = await r2.make();
    await assert.rejects(authenticate(link3, async () => "123456"), /Try again in/);     // even the right PIN waits
    r.dispose(); r2.dispose();
});

test("cancelling the PIN prompt aborts", async () => {
    const r = rig({}, []);
    const link = await r.make();
    await assert.rejects(authenticate(link, r.getPin), /Cancelled/);
    r.dispose();
});

/** Uploads a program (and the runtime) through Bluetooth; returns the log lines. */
async function upload(r, python, bundle) {
    const link = await r.make();
    const store = new BleFileStore(link, async () => "123456");
    const logs = [];
    await new Uploader(store, "", m => logs.push(m)).upload(python, "iotbit", bundle);
    return { logs, link, store };
}

test("upload over Bluetooth: runtime + program arrive intact, board stops the program and resets", async () => {
    const r = rig();
    const bundle = buildBundle();
    const { logs } = await upload(r, "basic.show_string('hi')\n", bundle);
    for (const rel of Object.keys(bundle.files)) assert.equal(fs.readFileSync(path.join(r.flash, "lib/espbits", rel), "utf8"), bundle.files[rel], rel);
    assert.equal(fs.readFileSync(path.join(r.flash, "lib/espbits/VERSION"), "utf8"), bundle.version);
    assert.equal(fs.readFileSync(path.join(r.flash, "program.py"), "utf8"), programHeader("iotbit") + "basic.show_string('hi')\n");
    assert.equal(fs.readFileSync(path.join(r.flash, "main.py"), "utf8"), MAIN_PY);
    assert.deepEqual(r.state.boards[0].hooks, ["stop_program", "reset"]);
    assert.ok(!fs.readdirSync(path.join(r.flash, "lib/espbits")).some(n => n.endsWith(".part")));
    assert.ok(logs.includes("installing runtime library ..."));
    r.dispose();
});

test("FINISH: the board answers the write BEFORE it resets, so the browser sees a successful write (task 232)", async () => {
    // Regression: a board that reset the chip inside the write handler never answered the write; real Web Bluetooth then rejected
    // it with "NetworkError" and every Bluetooth upload ended as "failed" although the files were on the board.
    const r = rig();
    const link = await r.make();
    const store = new BleFileStore(link, r.getPin);
    await store.begin();
    await link.send(P.T.FINISH);                                         // must resolve: the write was answered
    const reply = await link.take(f => f.type === P.replyOf(P.T.FINISH), "the FINISH reply");
    assert.equal(reply.payload.length, 0);
    assert.ok(await link.waitForDisconnect(5000), "the board resets a little later");
    assert.deepEqual(r.state.boards[0].hooks, ["stop_program", "reset"]);
    r.dispose();
});

test("a board with the old reset (inside the write handler) still finishes an upload: the reply is the proof", async () => {
    const r = rig({ legacyReset: true });
    const link = await r.make();
    const store = new BleFileStore(link, r.getPin);
    await store.begin();
    // what the old runtime did to the browser: the write of FINISH fails with the link, after the reply was notified
    await assert.rejects(link.send(P.T.FINISH), e => e.name === "NetworkError");
    r.dispose();
    const r2 = rig({ legacyReset: true });
    const bundle = buildBundle();
    const { logs, link: link2 } = await upload(r2, "basic.show_string('old')\n", bundle);
    assert.ok(!link2.connected);
    assert.match(fs.readFileSync(path.join(r2.flash, "program.py"), "utf8"), /old/);
    assert.deepEqual(r2.state.boards[0].hooks, ["stop_program", "reset"]);
    assert.ok(logs.includes("installing runtime library ..."));
    r2.dispose();
});

test("a FINISH write that fails without any reply stays an error", async () => {
    const r = rig({ mutateWrite: (n, bytes) => (bytes.length === 3 && bytes[2] === 0x20 ? null : undefined) });     // FINISH never reaches the board
    const link = await r.make();
    const store = new BleFileStore(link, r.getPin);
    await store.begin();
    link.timeoutMs = 500;
    await assert.rejects(store.finish(), /Timeout/);
    r.dispose();
});

test("connect: one automatic new attempt after a NetworkError, with a disconnect and a pause, nothing shown", async () => {
    const r = rig({ connectFails: 1, connectFailName: "NetworkError" });
    const started = Date.now();
    const link = await r.make();                                     // must succeed although the first gatt.connect() was rejected
    assert.ok(link.connected);
    assert.equal(r.state.connects, 2);
    assert.ok(r.state.disconnects >= 1, "disconnected before the second attempt");
    assert.ok(Date.now() - started >= 450, "a pause of about 500 ms");
    await link.sayHello();                                           // and the link works
    link.disconnect();
    r.dispose();
});

test("connect: exactly ONE new attempt (a second NetworkError is reported), no retry for other errors", async () => {
    const r = rig({ connectFails: 5, connectFailName: "NetworkError" });
    await assert.rejects(r.make(), e => e.name === "NetworkError");
    assert.equal(r.state.connects, 2);
    r.dispose();
    const r2 = rig({ connectFails: 5 });                             // an error without the NetworkError name
    await assert.rejects(r2.make());
    assert.equal(r2.state.connects, 1);
    r2.dispose();
});

test("connect: the user cancelling during the pause stops the retry; the reconnect after FINISH adds no retry of its own", async () => {
    const flash = tmp();
    const { bluetooth, state } = fakeBluetooth(flash, { connectFails: 1, connectFailName: "NetworkError" });
    const link = new BleLink(await requestBoard(bluetooth), 8000);
    const pending = link.connect();
    setTimeout(() => link.disconnect(), 100);                        // cancelled while the 500 ms pause runs
    await assert.rejects(pending, e => e.name === "NetworkError");
    assert.equal(state.connects, 1);
    state.dispose();
    const f2 = fakeBluetooth(tmp(), { connectFails: 1, connectFailName: "NetworkError" });
    const link2 = new BleLink(await requestBoard(f2.bluetooth), 8000);
    await assert.rejects(link2.reconnect(100), e => e.name === "NetworkError");      // one attempt, the loop itself is the retry
    assert.equal(f2.state.connects, 1);
    f2.state.dispose();
});

test("second upload skips the runtime and only rewrites a changed program", async () => {
    const r = rig();
    const bundle = buildBundle();
    await upload(r, "pass\n", bundle);
    const mtime = fs.statSync(path.join(r.flash, "lib/espbits/boot.py")).mtimeMs;
    const { logs } = await upload(r, "basic.show_string('second')\n", bundle);      // board restarted by the first FINISH
    assert.ok(logs.includes("runtime is up to date"), logs.join("|"));
    assert.equal(fs.statSync(path.join(r.flash, "lib/espbits/boot.py")).mtimeMs, mtime);
    assert.match(fs.readFileSync(path.join(r.flash, "program.py"), "utf8"), /second/);
    r.dispose();
});

test("a changed runtime version re-installs; unchanged files are not rewritten (hash diff)", async () => {
    const r = rig();
    const bundle = buildBundle();
    await upload(r, "pass\n", bundle);
    const mtime = fs.statSync(path.join(r.flash, "lib/espbits/boot.py")).mtimeMs;
    const newer = { version: "next", files: { ...bundle.files, "api.py": bundle.files["api.py"] + "# changed\n" } };
    await upload(r, "pass\n", newer);
    assert.match(fs.readFileSync(path.join(r.flash, "lib/espbits/api.py"), "utf8"), /# changed/);
    assert.equal(fs.readFileSync(path.join(r.flash, "lib/espbits/VERSION"), "utf8"), "next");
    assert.equal(fs.statSync(path.join(r.flash, "lib/espbits/boot.py")).mtimeMs, mtime);
    r.dispose();
});

test("a damaged DATA frame is detected by the CRC and the transfer resumes", async () => {
    const big = "x = 1\n".repeat(1500);
    for (const fault of ["corrupt", "drop"]) {
        const r = rig({
            mutateWrite: (n, bytes) => {
                if (n !== 40) return undefined;
                if (fault === "drop") return null;
                const b = bytes.slice(); b[b.length - 1] ^= 0x55; return b;
            }
        });
        const { store } = await upload(r, big, { version: "v", files: {} });
        assert.equal(fs.readFileSync(path.join(r.flash, "program.py"), "utf8"), programHeader("iotbit") + big, fault);
        assert.ok(r.state.writes > 40);
        assert.ok(!fs.existsSync(path.join(r.flash, "program.py.part")));
        r.dispose();
    }
});

test("a link that keeps corrupting gives up after the retries", async () => {
    const r = rig({ mutateWrite: (n, b) => { if (b[2] === 0x13 && b.length > 4 + 11) { const c = b.slice(); c[c.length - 1] ^= 1; return c; } return undefined; } });
    await assert.rejects(upload(r, "y = 2\n".repeat(2000), { version: "v", files: {} }), /keeps arriving damaged/);
    r.dispose();
});

test("a cut link leaves the old files and no .part; a later upload succeeds", async () => {
    const flash = tmp();
    fs.writeFileSync(path.join(flash, "program.py"), "OLD");
    const first = fakeBluetooth(flash, { mutateWrite: (n) => { if (n === 30) first.state.board.kill(); return undefined; } });
    const link = new BleLink(await requestBoard(first.bluetooth), 3000);
    await link.connect();
    const store = new BleFileStore(link, async () => "123456");
    await assert.rejects(new Uploader(store).upload("z = 3\n".repeat(500), "iotbit", { version: "v", files: {} }));
    assert.equal(fs.readFileSync(path.join(flash, "program.py"), "utf8"), "OLD");
    first.state.dispose();
    // the .part file of the killed process may remain; the next upload overwrites it and renames
    const second = fakeBluetooth(flash);
    const link2 = new BleLink(await requestBoard(second.bluetooth), 8000);
    await link2.connect();
    await new Uploader(new BleFileStore(link2, async () => "123456")).upload("z = 4\n", "iotbit", { version: "v", files: {} });
    assert.match(fs.readFileSync(path.join(flash, "program.py"), "utf8"), /z = 4/);
    assert.ok(!fs.existsSync(path.join(flash, "program.py.part")));
    second.state.dispose();
});

test("the board refuses writes to /ble.json and path tricks; STOP reaches the program", async () => {
    const r = rig();
    const link = await r.make();
    const store = new BleFileStore(link, r.getPin);
    await store.begin();
    await assert.rejects(store.putText("/ble.json", "{}"), e => e instanceof BleError && /path not allowed/.test(e.message));
    await assert.rejects(store.putText("/lib/espbits/../../x", "{}"), /path not allowed/);
    assert.equal(await store.readText("/lib/espbits/nothing"), null);
    await link.request(P.T.STOP);
    assert.ok(r.state.boards[0].hooks.includes("request_stop"));
    link.disconnect();
    r.dispose();
});

test("reconnect after the reset: the board comes back and the link authenticates again", async () => {
    const r = rig({ connectFails: 0 });
    const { link } = await upload(r, "pass\n", { version: "v", files: {} });
    assert.ok(!link.connected);
    await link.reconnect(5000);
    assert.equal(await authenticate(link, async () => "123456"), "123456");
    assert.equal(r.state.boards.length, 2, "a second board process = the restarted board");
    link.disconnect();
    r.dispose();
});

test("an unreachable board gives a clear timeout instead of hanging", async () => {
    const flash = tmp();
    const { bluetooth, state } = fakeBluetooth(flash, { mutateWrite: () => null });      // the board never receives anything
    const link = new BleLink(await requestBoard(bluetooth), 500);
    await link.connect();
    await assert.rejects(link.sayHello(), /Timeout/);
    state.dispose();
});

test("BOARD_TRANSPORTS equals the TRANSPORTS tuples of the board tables", () => {
    const { BOARD_TRANSPORTS, boardHasBle } = require("../../built/editor/transport/board-transports");
    const dir = path.join(__dirname, "../../runtime/espbits/boards");
    const found = {};
    for (const f of fs.readdirSync(dir).filter(n => n.endsWith(".py") && n !== "__init__.py")) {
        const m = /^TRANSPORTS = \(([^)]*)\)/m.exec(fs.readFileSync(path.join(dir, f), "utf8"));
        assert.ok(m, f + " defines TRANSPORTS");
        found[f.replace(".py", "")] = m[1].split(",").map(x => x.trim().replace(/"/g, "")).filter(Boolean);
    }
    assert.deepEqual(BOARD_TRANSPORTS, found);
    assert.deepEqual([boardHasBle("iotbit"), boardHasBle("matrixbit"), boardHasBle("webbitv2"), boardHasBle("foxbit"), boardHasBle("unknown")], [true, true, false, true, false]);
});

test("support check explains each reason", () => {
    const { describeBleSupport } = require("../../built/editor/ble/ble-ui");
    assert.equal(describeBleSupport(true, "iot:bit", { bluetooth: {} }).ok, true);
    assert.match(describeBleSupport(false, "Web-bit V2", { bluetooth: {} }).reason, /Web-bit V2 has no Bluetooth/);
    assert.match(describeBleSupport(true, "iot:bit", { userAgent: "Mozilla/5.0 Firefox/130.0" }).reason, /Firefox/);
    assert.match(describeBleSupport(true, "iot:bit", { userAgent: "Mozilla/5.0 Version/17 Safari/605" }).reason, /Safari/);
    assert.match(describeBleSupport(true, "iot:bit", { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130", platform: "Linux x86_64" }).reason, /enable-web-bluetooth/);
    assert.match(describeBleSupport(true, "iot:bit", { userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/130", platform: "Win32" }).reason, /no Web Bluetooth/);
    const reason = nav => describeBleSupport(true, "iot:bit", nav).reason;
    // the Linux flag hint is for Linux only
    assert.doesNotMatch(reason({ userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/130", platform: "Win32" }), /flags/);
    assert.doesNotMatch(reason({ userAgent: "Mozilla/5.0 (Macintosh) Chrome/130", platform: "MacIntel" }), /flags/);
    // Android reports Linux too but gets its own text
    const android = reason({ userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile", platform: "Linux armv8l" });
    assert.match(android, /Android/);
    assert.doesNotMatch(android, /flags/);
    // an insecure page is named first, whatever the browser
    assert.match(reason({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130", platform: "Linux x86_64", secure: false }), /https:\/\//);
    assert.doesNotMatch(reason({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130", platform: "Linux x86_64", secure: false }), /flags/);
    // iPhone / iPad: every browser, also an iPad that says Mac
    assert.match(reason({ userAgent: "Mozilla/5.0 (iPhone) CriOS/130 Mobile Safari/604", platform: "iPhone" }), /iPhone and iPad/);
    assert.match(reason({ userAgent: "Mozilla/5.0 (Macintosh) Version/17 Safari/605", platform: "MacIntel", maxTouchPoints: 5 }), /iPhone and iPad/);
    assert.match(reason({ userAgent: "Mozilla/5.0 (Android 14; Mobile) Firefox/130.0", platform: "Linux armv8l" }), /Firefox/);
});

test("error texts: device not found, blocked, network", () => {
    const { explainBleError } = require("../../built/editor/ble/ble-ui");
    assert.match(explainBleError(Object.assign(new Error("x"), { name: "NotFoundError" })), /enabled.*powered|powered/s);
    assert.match(explainBleError(Object.assign(new Error("x"), { name: "NetworkError" })), /Could not connect/);
    assert.equal(explainBleError(new BleError("plain")), "plain");
});

test("PIN store: per board, pending until bound, tolerant of broken storage", () => {
    const { PinStore } = require("../../built/editor/ble/pin-store");
    const data = new Map();
    const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k), key: i => [...data.keys()][i] ?? null, get length() { return data.size; } };
    const s = new PinStore(storage);
    assert.equal(s.hasAny(), false);
    s.setPending("111111");
    assert.equal(s.get("ESPBlocks-AAAA"), "111111");
    assert.equal(s.hasAny(), true);
    s.set("ESPBlocks-AAAA", "222222");
    assert.equal(s.pending(), null);
    assert.equal(s.get("ESPBlocks-AAAA"), "222222");
    assert.equal(s.get("ESPBlocks-BBBB"), null);
    s.clear();
    assert.equal(s.hasAny(), false);
    const broken = new PinStore({ getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } });
    broken.set("x", "1");
    assert.equal(broken.get("x"), null);
    assert.equal(new PinStore(null).get("x"), null);
});

test("the /ble.json text matches what the board verifies", async () => {
    const json = JSON.parse(await P.bleConfigJson("iotbit", "0a0b", "123456"));
    assert.deepEqual(json, { enabled: true, board: "iotbit", salt: "0a0b", pin_hash: crypto.createHash("sha256").update("0a0b123456").digest("hex") });
});
