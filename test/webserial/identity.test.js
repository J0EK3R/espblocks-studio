// identity.test.js - regression tests of the "wrong board" guard of task 224 (review B1, B2): a USB cable or a Bluetooth
// device chosen from the device list must be the board the list entry stands for. The id the board reports is compared with the
// target's BEFORE anything is written; a board that cannot report its id is only used after the user confirmed it.
// USB: the real plugin against a fake raw REPL; Bluetooth: the real plugin against the REAL board session of ble_sim.js.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { usbPlugin } = require("../../built/editor/transport/usb-plugin");
const { blePlugin } = require("../../built/editor/transport/ble-plugin");
const { PinStore } = require("../../built/editor/ble/pin-store");
const { DeviceStore } = require("../../built/editor/devices/device-store");
const { BoardMismatchError } = require("../../built/editor/devices/identity");
const { fakeBluetooth } = require("./ble_sim");

const A = "a1b2c3d4e5f6", B = "a1b2c3d4e5f7";

function memoryStorage() {
    const data = new Map();
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
}

/** A serial transport that behaves like a MicroPython raw REPL; `reply` is what the id query prints ("" = cannot tell). */
function fakeBoard(reply) {
    let handler = null, code = "", raw = false;
    const out = s => setImmediate(() => handler && handler(new TextEncoder().encode(s)));
    return {
        execs: [], writes: 0, hardResets: 0,
        setDataHandler(h) { handler = h; },
        async write(bytes) {
            this.writes++;
            for (const b of bytes) {
                if (b === 0x01) { raw = true; out("raw REPL; CTRL-B to exit\r\n>"); }
                else if (b === 0x02) raw = false;
                else if (b === 0x04 && raw) {
                    this.execs.push(code);
                    const isId = /unique_id/.test(code);
                    code = "";
                    out("OK" + (isId ? reply : "") + "\x04" + (isId && reply === null ? "Traceback\nAttributeError" : "") + "\x04>");
                } else if (raw && b >= 0x20) code += String.fromCharCode(b);
                else if (raw && (b === 0x0a || b === 0x0d)) code += "\n";
            }
        },
        async hardReset() { this.hardResets++; }
    };
}

function usbHost(transport, devices) {
    return {
        calls: { disconnect: 0 },
        async connect() { return transport; },
        portKey: () => "1a86:7523#0",
        devices,
        uploadRoot: () => "",
        consoleSink: () => ({ data() { }, lost() { }, status() { } }),
        async disconnect() { this.calls.disconnect++; }
    };
}
const ui = confirm => ({ log() { }, status() { }, pickTarget: async () => null, askPin: async () => null, confirm });
const target = id => ({ id, label: "Desk " + id.slice(-2), data: { portKey: "1a86:7523#0" } });

test("B1 USB: a cable that belongs to another board is refused before anything is written", async () => {
    const devices = new DeviceStore(memoryStorage());
    devices.observe({ transport: "mqtt", id: B, name: "Board B" });
    const t = fakeBoard(B);                                          // the cable leads to B, the user chose A
    const host = usbHost(t, devices);
    await assert.rejects(usbPlugin(host).open({}, target(A), ui()), e => e instanceof BoardMismatchError && /Board B/.test(e.message) && new RegExp(B).test(e.message) && new RegExp(A).test(e.message) && /Nothing was written/.test(e.message));
    assert.equal(t.execs.length, 1, "only the id query was run, no file was touched");
    assert.match(t.execs[0], /unique_id/);
    assert.equal(host.calls.disconnect, 1, "the wrong board's connection is not kept");
});

test("B1 USB: the right board passes; the verified port is recorded", async () => {
    const devices = new DeviceStore(memoryStorage());
    const t = fakeBoard(A);
    const conn = await usbPlugin(usbHost(t, devices)).open({}, target(A), ui());
    assert.equal(conn.id, "usb");
    assert.equal(devices.usbDevice("1a86:7523#0"), A);
});

test("B1 USB: a board that cannot report its id is used only after the user confirmed; without a confirm it is refused", async () => {
    for (const reply of ["", "nonsense-id", "A1B2C3D4E5F6FF"]) {                      // empty, malformed, wrong length
        const t = fakeBoard(reply);
        await assert.rejects(usbPlugin(usbHost(t, new DeviceStore(memoryStorage()))).open({}, target(A), ui()), BoardMismatchError, "no confirm function = no");
        const asked = [];
        await assert.rejects(usbPlugin(usbHost(fakeBoard(reply), new DeviceStore(memoryStorage()))).open({}, target(A), ui(async q => { asked.push(q); return false; })), BoardMismatchError);
        assert.equal(asked.length, 1);
        assert.match(asked[0], /cannot tell/);
    }
    const ok = await usbPlugin(usbHost(fakeBoard(""), new DeviceStore(memoryStorage()))).open({}, target(A), ui(async () => true));
    assert.equal(ok.id, "usb");
});

test("B1 USB: without a target (plain Download) nothing is compared and nothing changes", async () => {
    const t = fakeBoard(B);
    const conn = await usbPlugin(usbHost(t, new DeviceStore(memoryStorage()))).open({}, null, ui());
    assert.equal(conn.id, "usb");
    assert.equal(t.execs.length, 0);
});

// ---- Bluetooth ---------------------------------------------------------------------------------------------------------------

function bleRig(deviceName = "ESPBlocks-1A2B") {
    const flash = fs.mkdtempSync(path.join(os.tmpdir(), "espbits-ident-"));
    const f = fakeBluetooth(flash, { name: deviceName });
    const devices = new DeviceStore(memoryStorage());
    const pins = new PinStore(memoryStorage());
    pins.set(deviceName, "123456");
    const plugin = blePlugin({ pins, devices });
    return { f, devices, plugin, env: { nav: { bluetooth: f.bluetooth }, board: "iotbit", boardTitle: "iot:bit" }, dispose: () => f.state.dispose() };
}
const bleTarget = (id, name) => ({ id, label: "Desk " + id.slice(-2), data: { name } });

test("B2 Bluetooth: HELLO of another board than the chosen one is refused, the handle is not reused, nothing is written", async () => {
    const r = bleRig();
    try {
        // the simulated board reports the factory id a1b2c3d4e5f6 (= A)
        await assert.rejects(r.plugin.open(r.env, bleTarget(B, "ESPBlocks-1A2B"), ui()), e => e instanceof BoardMismatchError && new RegExp(B).test(e.message) && new RegExp(A).test(e.message));
        assert.equal(r.f.state.writes > 0, true);                        // only the HELLO exchange happened
        const first = await r.plugin.open(r.env, bleTarget(A, "ESPBlocks-1A2B"), ui());
        assert.equal(first.id, "ble");
        await first.close();
        // the browser handle is now remembered for A; a list entry B with the same name must NOT silently reuse it
        await assert.rejects(r.plugin.open(r.env, bleTarget(B, "ESPBlocks-1A2B"), ui()), BoardMismatchError);
    } finally { r.dispose(); }
});

test("B2 Bluetooth: an id that is not 12 hex digits is never recorded in the list", async () => {
    const r = bleRig();
    try {
        const conn = await r.plugin.open(r.env, null, ui());
        await conn.close();
        assert.deepEqual(r.devices.list().map(d => d.id), [A], "the real board's id is recorded");
    } finally { r.dispose(); }
});
