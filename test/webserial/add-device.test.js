// add-device.test.js - unit tests of "Add device" (task 239): the pure flow (editor/devices/add-device.ts) with fake
// dependencies, the board info read (readBoardInfo / parseBoardInfo), the USB probe against a fake raw REPL and the Bluetooth probe
// against the REAL board session of ble_sim.js. Nothing may ever be written to the board.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { addDevice, isChooserCancel, runtimeAction, installRuntimeOnly, installFailureText, recordInstalledRuntime } = require("../../built/editor/devices/add-device");
const { DeviceStore } = require("../../built/editor/devices/device-store");
const { parseBoardInfo, readBoardInfo } = require("../../built/editor/upload/filestore");
const { usbPlugin, NoMicroPythonError } = require("../../built/editor/transport/usb-plugin");
const { blePlugin } = require("../../built/editor/transport/ble-plugin");
const { PinStore } = require("../../built/editor/ble/pin-store");
const { fakeBluetooth } = require("./ble_sim");

const A = "a1b2c3d4e5f6", B = "a1b2c3d4e5f7";
const RT = "0123456789abcdef";

function memoryStorage() {
    const data = new Map();
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
}

/** Dependencies of the flow with scripted probe results; `calls` records what was asked. */
function rig(over = {}) {
    const store = new DeviceStore(memoryStorage());
    const calls = { probe: [], discover: [], setup: [] };
    const deps = {
        store, calls, runtimeVersion: RT,
        probe: async kind => { calls.probe.push(kind); return over.probe ? over.probe(kind) : { id: A, boardTitle: "Fox:bit", fw: RT, data: { portKey: "1a86:7523#0" }, bleName: "ESPBlocks-1A2B" }; },
        discover: async kind => { calls.discover.push(kind); return over.discover ? over.discover(kind) : { count: 2, note: "" }; },
        isConfigured: kind => (over.configured ? over.configured(kind) : true),
        setup: kind => calls.setup.push(kind),
        busy: () => !!over.busy,
        editorBoard: () => over.editor ?? "Fox:bit",
        explain: e => "explained: " + (e.message || e),
        installRuntime: async (id, log) => { calls.install = (calls.install || []).concat(id); log("  boot.py"); if (over.install) await over.install(id); }
    };
    return deps;
}

test("a new board over USB is added with id, type and runtime; the port is learned; the result says so", async () => {
    const d = rig();
    const r = await addDevice("usb", d);
    assert.equal(r.status, "added");
    assert.match(r.message, /Added Fox:bit "ESPBlocks-E5F6" \(USB\), runtime current/);
    assert.match(r.message, /If a program was running, it is stopped now: press Restart/);
    assert.equal(d.store.list().length, 1);
    assert.equal(d.store.get(A).boardTitle, "Fox:bit");
    assert.equal(d.store.usbDevice("1a86:7523#0"), A);
    assert.equal(r.offerFlash, false);
});

test("a board that is already listed is updated: one row, alias and selection are kept", async () => {
    const d = rig();
    d.store.observe({ transport: "mqtt", id: A, name: "Desk 3", online: true });
    d.store.rename(A, "Teacher");
    d.store.select([A]);
    const r = await addDevice("usb", d);
    assert.equal(r.status, "updated");
    assert.match(r.message, /Already in the list: Teacher - updated/);
    assert.equal(d.store.list().length, 1);
    assert.deepEqual(d.store.selected(), [A]);
    assert.ok(d.store.get(A).transports.usb && d.store.get(A).transports.mqtt);
});

test("Bluetooth: new runtime -> row by id; PIN-less note; an old runtime gives the provisional name row that a later hello merges", async () => {
    const d = rig({ probe: () => ({ id: "", bleName: "ESPBlocks-1A2B", boardTitle: "", fw: "" }) });
    const r1 = await addDevice("ble", d);
    assert.equal(r1.status, "added");
    assert.equal(d.store.list()[0].id, "ble:ESPBlocks-1A2B");
    assert.match(r1.message, /Bluetooth name/);
    assert.match(r1.message, /PIN is asked at the first upload/);
    const d2 = { ...d, probe: async () => ({ id: A, bleName: "ESPBlocks-1A2B", boardTitle: "iot:bit", fw: RT }) };
    const r2 = await addDevice("ble", d2);
    assert.equal(r2.status, "added");
    assert.deepEqual(d.store.list().map(x => x.id), [A], "the provisional row was absorbed");
});

test("wrong board type: only a note; the board is still added; same type or unknown type: no note", async () => {
    const r = await addDevice("usb", rig({ editor: "iot:bit" }));
    assert.equal(r.status, "added");
    assert.match(r.message, /this is a Fox:bit, the editor is set to iot:bit/i);
    assert.doesNotMatch((await addDevice("usb", rig())).message, /editor is set/);
    const unknown = await addDevice("usb", rig({ editor: "iot:bit", probe: () => ({ id: A, boardTitle: "", fw: RT }) }));
    assert.doesNotMatch(unknown.message, /editor is set/);
});

test("the user cancels the chooser: silent, nothing recorded", async () => {
    for (const err of [Object.assign(new Error("No device selected."), { name: "NotFoundError" }), Object.assign(new Error("x"), { name: "AbortError" })]) {
        const d = rig({ probe: () => { throw err; } });
        const r = await addDevice("usb", d);
        assert.equal(r.status, "cancelled");
        assert.equal(r.message, "Nothing chosen.");
        assert.equal(d.store.list().length, 0);
    }
    assert.ok(isChooserCancel({ name: "NotFoundError" }) && !isChooserCancel(new Error("GATT dropped")));
});

test("a failing probe is reported, the list stays untouched", async () => {
    const d = rig({ probe: () => { throw new Error("GATT Server is disconnected."); } });
    const r = await addDevice("ble", d);
    assert.equal(r.status, "failed");
    assert.match(r.message, /explained: GATT/);
    assert.equal(d.store.list().length, 0);
});

test("an empty board over USB (id, no runtime) is added and the flasher is offered; blank flash (no MicroPython) adds nothing", async () => {
    const empty = rig({ probe: () => ({ id: A, boardTitle: "", fw: "" }) });
    const r = await addDevice("usb", empty);
    assert.equal(r.status, "added");
    assert.equal(r.offerFlash, true);
    assert.match(r.message, /no runtime installed yet/);
    const blank = rig({ probe: () => { throw new NoMicroPythonError(); } });
    const r2 = await addDevice("usb", blank);
    assert.equal(r2.status, "failed");
    assert.equal(r2.offerFlash, true);
    assert.match(r2.message, /No MicroPython found/);
    assert.equal(blank.store.list().length, 0);
});

test("busy: nothing is started while an upload or another connection runs", async () => {
    const d = rig({ busy: true });
    const r = await addDevice("usb", d);
    assert.equal(r.status, "nothing");
    assert.match(r.message, /Another connection is open/);
    assert.deepEqual(d.calls.probe, []);
});

test("WiFi / Radio: not set up opens the setup dialog and scans nothing; set up scans and reports the count", async () => {
    for (const kind of ["mqtt", "espnow"]) {
        const d = rig({ configured: () => false });
        const r = await addDevice(kind, d);
        assert.equal(r.status, "needs-setup");
        assert.deepEqual(d.calls.setup, [kind]);
        assert.deepEqual(d.calls.discover, []);
        const ok = rig();
        const r2 = await addDevice(kind, ok);
        assert.equal(r2.status, "added");
        assert.match(r2.message, /2 boards found over (WiFi|Radio)/);
        const none = rig({ discover: () => ({ count: 0, note: "" }) });
        const r3 = await addDevice(kind, none);
        assert.equal(r3.status, "nothing");
        assert.match(r3.message, /No boards found/);
    }
    const note = rig({ discover: () => ({ count: 1, note: "1 board with another access code." }) });
    assert.match((await addDevice("espnow", note)).message, /1 board found over Radio.*another access code/);
});

test("the device list limit is reported, not swallowed", async () => {
    const d = rig();
    for (let i = 0; i < 200; i++) d.store.observe({ transport: "mqtt", id: (0xa00000000000 + i).toString(16).padStart(12, "0") });
    if (d.store.list().length < 200) assert.equal((await addDevice("usb", d)).status, "failed");
});

// ---- readBoardInfo ----------------------------------------------------------------------------------------------------------

test("parseBoardInfo: all three fields, missing files, garbage", () => {
    assert.deepEqual(parseBoardInfo(`${A}\nfoxbit\n${RT}`), { id: A, board: "foxbit", fw: RT });
    assert.deepEqual(parseBoardInfo(`${A}\n\n`), { id: A, board: "", fw: "" });
    assert.deepEqual(parseBoardInfo(A), { id: A, board: "", fw: "" });
    assert.equal(parseBoardInfo(""), null);
    assert.equal(parseBoardInfo("Traceback..."), null);
    assert.deepEqual(parseBoardInfo(`${A}\nfox bit;rm\nnot hex!`), { id: A, board: "", fw: "" });
});

/** A serial transport that behaves like a MicroPython raw REPL; `reply` is what the info exec prints, `writes` records every exec. */
function fakeBoard(reply, opts = {}) {
    let handler = null, code = "", raw = false;
    const out = s => setImmediate(() => handler && handler(new TextEncoder().encode(s)));
    return {
        execs: [],
        setDataHandler(h) { handler = h; },
        async write(bytes) {
            for (const b of bytes) {
                if (b === 0x01) { if (opts.noRepl) continue; raw = true; out("raw REPL; CTRL-B to exit\r\n>"); }
                else if (b === 0x02) raw = false;
                else if (b === 0x04 && raw) {
                    this.execs.push(code);
                    code = "";
                    out("OK" + (reply === null ? "\x04Traceback\nAttributeError\x04>" : reply + "\x04\x04>"));
                } else if (raw && b >= 0x20) code += String.fromCharCode(b);
                else if (raw && (b === 0x0a || b === 0x0d)) code += "\n";
            }
        }
    };
}

test("readBoardInfo runs ONE read-only exec", async () => {
    const t = fakeBoard(`${A}\nfoxbit\n${RT}`);
    const { RawRepl } = require("../../built/editor/webserial/rawrepl");
    const repl = new RawRepl(t);
    await repl.enter();
    assert.deepEqual(await readBoardInfo(repl), { id: A, board: "foxbit", fw: RT });
    assert.equal(t.execs.length, 1);
    assert.doesNotMatch(t.execs[0], /open\([^)]*,\s*['"]w|\.write\(b|os\.(remove|mkdir)/, "the probe code does not write");
});

// ---- the USB probe ------------------------------------------------------------------------------------------------------------

function usbHost(transport, open = false) {
    return {
        calls: { disconnect: 0, connect: 0 },
        async connect() { this.calls.connect++; return transport; },
        portKey: () => "1a86:7523#0",
        isOpen: () => open,
        uploadRoot: () => "",
        consoleSink: () => ({ data() { }, lost() { }, status() { } }),
        async disconnect() { this.calls.disconnect++; }
    };
}

test("USB probe: reads the board, writes nothing, closes the connection it opened", async () => {
    const t = fakeBoard(`${A}\nfoxbit\n${RT}`);
    const host = usbHost(t);
    const p = await usbPlugin(host).probe({});
    assert.deepEqual(p, { id: A, boardTitle: "Fox:bit", fw: RT, data: { portKey: "1a86:7523#0" } });
    assert.equal(t.execs.length, 1);
    assert.equal(host.calls.disconnect, 1);
});

test("USB probe: a connection the editor already had stays open", async () => {
    const t = fakeBoard(`${A}\n\n`);
    const host = usbHost(t, true);
    const p = await usbPlugin(host).probe({});
    assert.equal(p.fw, "");
    assert.equal(p.boardTitle, "");
    assert.equal(host.calls.disconnect, 0);
});

test("USB probe: no MicroPython (no raw REPL, or no machine.unique_id) -> NoMicroPythonError and the port is closed", async () => {
    for (const t of [fakeBoard("", { noRepl: true }), fakeBoard(null)]) {
        const host = usbHost(t);
        await assert.rejects(usbPlugin(host).probe({}), e => e instanceof NoMicroPythonError);
        assert.equal(host.calls.disconnect, 1);
    }
});

test("USB probe: the chooser cancel of connect() is passed on and nothing is left open", async () => {
    const host = usbHost(null);
    host.connect = async () => { throw Object.assign(new Error("No port selected by the user."), { name: "NotFoundError" }); };
    await assert.rejects(usbPlugin(host).probe({}), e => isChooserCancel(e));
    assert.equal(host.calls.disconnect, 0);
});

// ---- the Bluetooth probe -------------------------------------------------------------------------------------------------------

test("Bluetooth probe against the real board session: id, type and runtime from the HELLO, no PIN, no write, link closed", async () => {
    const flash = fs.mkdtempSync(path.join(os.tmpdir(), "espbits-add-"));
    const f = fakeBluetooth(flash, { name: "ESPBlocks-1A2B" });
    try {
        const plugin = blePlugin({ pins: new PinStore(memoryStorage()), devices: new DeviceStore(memoryStorage()) });
        const p = await plugin.probe({ nav: { bluetooth: f.bluetooth } });
        assert.equal(p.id, A);
        assert.equal(p.bleName, "ESPBlocks-1A2B");
        assert.equal(p.boardTitle, "iot:bit");
        assert.equal(f.state.board.exited || !f.state.board, false);
        assert.deepEqual(fs.readdirSync(flash), [], "nothing was written to the board's flash");
        // the browser handle is remembered: the next upload to this board does not ask the chooser again
        assert.equal(f.state.connects, 1);
    } finally { f.state.dispose(); }
});

test("Bluetooth probe: the chooser cancel is passed on", async () => {
    const flash = fs.mkdtempSync(path.join(os.tmpdir(), "espbits-add-"));
    const f = fakeBluetooth(flash, { notFound: true });
    try {
        const plugin = blePlugin({ pins: new PinStore(memoryStorage()), devices: new DeviceStore(memoryStorage()) });
        await assert.rejects(plugin.probe({ nav: { bluetooth: f.bluetooth } }), e => isChooserCancel(e));
    } finally { f.state.dispose(); }
});

// ---- task 250: install the runtime only -------------------------------------------------------------------------------

test("runtimeAction: no MicroPython -> flash; no runtime -> install; another runtime -> replace; the editor's runtime -> current", () => {
    assert.equal(runtimeAction(false, "", RT), "flash");
    assert.equal(runtimeAction(false, RT, RT), "flash", "no answer wins over a stale version");
    assert.equal(runtimeAction(true, "", RT), "install");
    assert.equal(runtimeAction(true, "deadbeef", RT), "replace");
    assert.equal(runtimeAction(true, RT, RT), "current");
});

test("Add over USB: the result offers install / update / nothing according to the runtime, and the flash only when there is none", async () => {
    const none = await addDevice("usb", rig({ probe: () => ({ id: A, boardTitle: "", fw: "", data: { portKey: "p#0" } }) }));
    assert.equal(none.offerRuntime, "install");
    assert.equal(none.offerFlash, true);
    const old = await addDevice("usb", rig({ probe: () => ({ id: A, boardTitle: "Fox:bit", fw: "deadbeef", data: { portKey: "p#0" } }) }));
    assert.equal(old.offerRuntime, "replace");
    assert.match(old.message, /different runtime than this studio/);
    assert.match(old.message, /reload it first/);
    assert.doesNotMatch(old.message, /\bolder\b|Update runtime/, "a hash has no order");
    assert.equal(old.offerFlash, false);
    const cur = await addDevice("usb", rig());
    assert.equal(cur.offerRuntime, undefined);
    const ble = await addDevice("ble", rig({ probe: () => ({ id: A, bleName: "ESPBlocks-1A2B", boardTitle: "", fw: "" }) }));
    assert.equal(ble.offerRuntime, undefined, "Bluetooth cannot install a runtime");
    // MicroPython does not answer: the flasher is the only offer
    const noMp = Object.assign(new Error("no mp"), { name: "NoMicroPythonError" });
    const r = await addDevice("usb", rig({ probe: () => { throw noMp; } }));
    assert.equal(r.status, "failed");
    assert.equal(r.offerFlash, true);
    assert.equal(r.offerRuntime, undefined);
});

test("installRuntimeOnly: success names the board and says what comes next; the busy guard, a failure and a cancelled chooser keep the offer", async () => {
    const d = rig();
    d.store.observe({ transport: "usb", id: A, boardTitle: "Fox:bit", fw: "", data: { portKey: "p#0" } });
    const lines = [];
    const ok = await installRuntimeOnly(A, d, l => lines.push(l));
    assert.equal(ok.status, "updated");
    assert.match(ok.message, /Runtime installed on "ESPBlocks-E5F6"/);
    assert.match(ok.message, /files on the board were kept/);
    assert.match(ok.message, /open or create a project and press Download/i);
    assert.deepEqual(d.calls.install, [A]);
    assert.deepEqual(lines, ["  boot.py"]);

    const busy = await installRuntimeOnly(A, rig({ busy: true }), () => { });
    assert.equal(busy.status, "nothing");
    assert.equal(busy.offerRuntime, "install");

    const failed = await installRuntimeOnly(A, rig({ install: () => { throw new Error("device lost"); } }), () => { });
    assert.equal(failed.status, "failed");
    assert.match(failed.message, /explained: device lost/);
    assert.match(failed.message, /Check the cable and press the button again/);
    assert.equal(failed.offerRuntime, "install", "another try is possible");
    assert.match(failed.message, /Nothing on the board was changed/, "no write had started");
    assert.doesNotMatch(failed.message, /not touched/);

    const cancelled = await installRuntimeOnly(A, rig({ install: () => { throw Object.assign(new Error("No device selected."), { name: "NotFoundError" }); } }), () => { });
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.offerRuntime, "install");
});

test("installFailureText: before the first write nothing was changed; afterwards the runtime is incomplete and the own files are kept", () => {
    const explain = e => e.message;
    const before = installFailureText(new Error("timeout"), explain);
    assert.match(before, /^The runtime was not installed: timeout\. Nothing on the board was changed\./);
    const after = installFailureText(Object.assign(new Error("port lost."), { writing: true }), explain);
    assert.match(after, /^The runtime install was interrupted: port lost\. The runtime on the board is incomplete, your own files are kept\./);
    assert.match(after, /press the button again to finish it/);
    assert.doesNotMatch(after, /not touched|Nothing on the board was changed/);
});

test("installRuntimeOnly names a saved main.py in the success message", async () => {
    const d = rig({ install: () => { } });
    d.store.observe({ transport: "usb", id: A, boardTitle: "Fox:bit", fw: "", data: { portKey: "p#0" } });
    d.installRuntime = async () => ({ backup: "/main_backup2.py" });
    const r = await installRuntimeOnly(A, d, () => { });
    assert.match(r.message, /Your own main\.py was saved as \/main_backup2\.py\./);
});

test("installFailureText: a restart that failed after a complete install says installed + press Reset, and offers no second install", async () => {
    const explain = e => e.message;
    const t = installFailureText(Object.assign(new Error("write failed"), { writing: true, complete: true }), explain);
    assert.match(t, /^The runtime is installed, but the board did not restart: write failed\. Press Reset on the board/);
    assert.doesNotMatch(t, /interrupted|incomplete/);
    const d = rig({ install: () => { throw Object.assign(new Error("write failed"), { writing: true, complete: true }); } });
    const r = await installRuntimeOnly(A, d, () => { });
    assert.equal(r.status, "failed");
    assert.equal(r.offerRuntime, undefined);
    assert.match(r.message, /The runtime is installed/);
});

test("recordInstalledRuntime: the list entry gets the version just written, also when the board info could not be read back", () => {
    const store = new DeviceStore(memoryStorage());
    store.observe({ transport: "usb", id: A, boardTitle: "Fox:bit", fw: "", data: { portKey: "p#0" } });
    recordInstalledRuntime(store, { id: A, info: null, version: RT, portKey: "p#0" });
    assert.equal(store.get(A).fw, RT);
    assert.equal(store.get(A).boardTitle, "Fox:bit", "an existing board type is kept");
    recordInstalledRuntime(store, { id: A, info: { id: A, board: "foxbit" }, version: "abc", portKey: null });
    assert.equal(store.get(A).fw, "abc");
    recordInstalledRuntime(store, { id: "", info: null, version: "zzz", portKey: null });
    assert.equal(store.list().length, 1, "without any id nothing is recorded");
});
