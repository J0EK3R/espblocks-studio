// portreturn.test.js - finding the serial port of a board again after it restarted (editor/usbserial/port-return.ts):
// the ESP32-S2's native USB port disappears and returns, other boards must never be taken in its place.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { waitForPort, sameDevice } = require("../../built/editor/usbserial/port-return");

/** A fake SerialPort with USB ids; `openFails` = number of open() calls that fail before it works. */
function port(vid, pid, openFails = 0) {
    return { vid, pid, tries: 0, getInfo() { return { usbVendorId: vid, usbProductId: pid }; },
        async open() { if (this.tries++ < openFails) throw new Error("not ready"); } };
}
const opener = async p => { await p.open(); };
/** An API whose getPorts() answers from a list that the test changes over time. */
function api(list) { return { getPorts: async () => list(), requestPort: async () => { throw new Error("no dialog expected"); } }; }

test("the same port object returns: it is reopened without a dialog", async () => {
    const old = port(0x303a, 0x4001);
    const r = await waitForPort(api(() => [old]), old, opener, 1000, 10);
    assert.equal(r.kind, "port");
    assert.equal(r.port, old);
});

test("the board is listed after a delay and opens only on the third try", async () => {
    const old = port(0x303a, 0x4001);
    const back = port(0x303a, 0x4001, 2);
    let polls = 0;
    const r = await waitForPort(api(() => (++polls < 4 ? [] : [back])), old, opener, 3000, 10);
    assert.equal(r.kind, "port");
    assert.equal(r.port, back);
    assert.equal(back.tries, 3);
});

test("a board with other USB ids is never taken", async () => {
    const old = port(0x303a, 0x4001);
    const other = port(0x1a86, 0x55d4);
    const r = await waitForPort(api(() => [other]), old, opener, 200, 10);
    assert.equal(r.kind, "gone");
    assert.equal(other.tries, 0);
});

test("two boards with the same ids and none of them is the old object: ambiguous, nothing is opened", async () => {
    const old = port(0x303a, 0x4001);
    const a = port(0x303a, 0x4001), b = port(0x303a, 0x4001);
    const r = await waitForPort(api(() => [a, b]), old, opener, 500, 10);
    assert.equal(r.kind, "ambiguous");
    assert.equal(a.tries + b.tries, 0);
});

test("two boards with the same ids: the old object wins, the other board is left alone", async () => {
    const old = port(0x303a, 0x4001), other = port(0x303a, 0x4001);
    const r = await waitForPort(api(() => [other, old]), old, opener, 500, 10);
    assert.equal(r.kind, "port");
    assert.equal(r.port, old);
    assert.equal(other.tries, 0);
});

test("the old object is listed but its device never comes back: gone, the second board is not taken", async () => {
    const old = port(0x303a, 0x4001, 1e9), other = port(0x303a, 0x4001);
    const r = await waitForPort(api(() => [other, old]), old, opener, 200, 10);
    assert.equal(r.kind, "gone");
    assert.equal(other.tries, 0);
});

test("nothing comes back: gone after the wait; ports without ids never match", async () => {
    const old = port(0x303a, 0x4001);
    assert.equal((await waitForPort(api(() => []), old, opener, 100, 10)).kind, "gone");
    assert.equal(sameDevice({}, old), false);
});
