// portreturn.test.js - finding the serial port of a board again after it restarted (editor/usbserial/port-return.ts):
// the ESP32-S2's native USB port disappears and returns, other boards must never be taken in its place.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { waitForPort, sameDevice, countSameId } = require("../../built/editor/usbserial/port-return");

/** A fake SerialPort with USB ids; `openFails` = number of open() calls that fail before it works. */
function port(vid, pid, openFails = 0) {
    return { vid, pid, tries: 0, getInfo() { return { usbVendorId: vid, usbProductId: pid }; },
        async open() { if (this.tries++ < openFails) throw new Error("not ready"); } };
}
const opener = async p => { await p.open(); };
/** Options of waitForPort: `count` = same-id ports seen before the loss. */
function opts(waitMs, count = 1, extra = {}) {
    const watch = { idCount: count, cancelled: false };
    return { open: opener, release: async p => { p.released = true; }, waitMs, pollMs: 10, settleMs: 0, watch, ...extra };
}
/** An API whose getPorts() answers from a list that the test changes over time. */
function api(list) { return { getPorts: async () => list(), requestPort: async () => { throw new Error("no dialog expected"); } }; }

test("the same port object returns: it is reopened without a dialog", async () => {
    const old = port(0x303a, 0x4001);
    const r = await waitForPort(api(() => [old]), old, opts(1000));
    assert.equal(r.kind, "port");
    assert.equal(r.port, old);
});

test("the board is listed after a delay and opens only on the third try", async () => {
    const old = port(0x303a, 0x4001);
    const back = port(0x303a, 0x4001, 2);
    let polls = 0;
    const r = await waitForPort(api(() => (++polls < 4 ? [] : [back])), old, opts(3000));
    assert.equal(r.kind, "port");
    assert.equal(r.port, back);
    assert.equal(back.tries, 3);
});

test("a board with other USB ids is never taken", async () => {
    const old = port(0x303a, 0x4001);
    const other = port(0x1a86, 0x55d4);
    const r = await waitForPort(api(() => [other]), old, opts(200));
    assert.equal(r.kind, "gone");
    assert.equal(other.tries, 0);
});

test("two boards with the same ids and none of them is the old object: ambiguous, nothing is opened", async () => {
    const old = port(0x303a, 0x4001);
    const a = port(0x303a, 0x4001), b = port(0x303a, 0x4001);
    const r = await waitForPort(api(() => [a, b]), old, opts(500));
    assert.equal(r.kind, "ambiguous");
    assert.equal(a.tries + b.tries, 0);
});

test("two boards with the same ids: the old object wins, the other board is left alone", async () => {
    const old = port(0x303a, 0x4001), other = port(0x303a, 0x4001);
    const r = await waitForPort(api(() => [other, old]), old, opts(500));
    assert.equal(r.kind, "port");
    assert.equal(r.port, old);
    assert.equal(other.tries, 0);
});

test("the old object is listed but its device never comes back: gone, the second board is not taken", async () => {
    const old = port(0x303a, 0x4001, 1e9), other = port(0x303a, 0x4001);
    const r = await waitForPort(api(() => [other, old]), old, opts(200));
    assert.equal(r.kind, "gone");
    assert.equal(other.tries, 0);
});

test("nothing comes back: gone after the wait; ports without ids never match", async () => {
    const old = port(0x303a, 0x4001);
    assert.equal((await waitForPort(api(() => []), old, opts(100))).kind, "gone");
    assert.equal(sameDevice({}, old), false);
});

test("two boards with the same ids were plugged in before the loss: the one that is listed is NOT taken in place of the lost one", async () => {
    const old = port(0x303a, 0x4001), b = port(0x303a, 0x4001);
    const r = await waitForPort(api(() => [b]), old, opts(300, 2));
    assert.equal(r.kind, "ambiguous");
    assert.equal(b.tries, 0);
});

test("the same with an empty list first and the other board listed later", async () => {
    const old = port(0x303a, 0x4001), b = port(0x303a, 0x4001);
    let polls = 0;
    const r = await waitForPort(api(() => (++polls < 5 ? [] : [b])), old, opts(400, 2));
    assert.equal(r.kind, "ambiguous");
    assert.equal(b.tries, 0);
});

test("with two boards the old object is still taken when it comes back", async () => {
    const old = port(0x303a, 0x4001), b = port(0x303a, 0x4001);
    let polls = 0;
    const r = await waitForPort(api(() => (++polls < 3 ? [b] : [b, old])), old, opts(1000, 2));
    assert.equal(r.kind, "port");
    assert.equal(r.port, old);
    assert.equal(b.tries, 0);
});

test("a second board seen while the new object settles stops the automatic match", async () => {
    const old = port(0x303a, 0x4001), a2 = port(0x303a, 0x4001), b = port(0x303a, 0x4001);
    let polls = 0;
    const r = await waitForPort(api(() => (++polls < 2 ? [a2] : [a2, b])), old, opts(300, 1, { settleMs: 20 }));
    assert.equal(r.kind, "ambiguous");
    assert.equal(a2.tries + b.tries, 0);
});

test("a single board that comes back as a new object is taken without a dialog (count 1, stays alone)", async () => {
    const old = port(0x303a, 0x4001), a2 = port(0x303a, 0x4001);
    const r = await waitForPort(api(() => [a2]), old, opts(500, 1, { settleMs: 20 }));
    assert.equal(r.kind, "port");
    assert.equal(r.port, a2);
});

test("the count seen on connect events before the loss counts: watch.idCount raised from outside", async () => {
    const old = port(0x303a, 0x4001), b = port(0x303a, 0x4001);
    const o = opts(300, 1);
    o.watch.idCount = 2;                                     // a connect event showed a second board earlier
    const r = await waitForPort(api(() => [b]), old, o);
    assert.equal(r.kind, "ambiguous");
    assert.equal(b.tries, 0);
});

test("cancelling ends the wait at once; a port opened meanwhile is released", async () => {
    const old = port(0x303a, 0x4001);
    const o = opts(5000);
    const r1 = waitForPort(api(() => []), old, o);
    setTimeout(() => { o.watch.cancelled = true; }, 40);
    assert.equal((await r1).kind, "cancelled");
    // cancelled while the open is running
    const o2 = opts(5000, 1, { open: async p => { await new Promise(res => setTimeout(res, 50)); o2.watch.cancelled = true; } });
    const r2 = await waitForPort(api(() => [old]), old, o2);
    assert.equal(r2.kind, "cancelled");
    assert.equal(old.released, true);
});

test("countSameId counts the port in use and equal boards, never less than 1", async () => {
    const old = port(0x303a, 0x4001), b = port(0x303a, 0x4001), c = port(0x1a86, 0x55d4);
    assert.equal(await countSameId(api(() => [old, b, c]), old), 2);
    assert.equal(await countSameId(api(() => []), old), 1);
});
