// espnow.test.js - ESP-NOW upload end to end (no browser): the editor's stick client, secure channel and plugin against
// the REAL radio stick code and REAL target board code (transport, secure channel, protocol session) running in
// test/webserial/enow_sim.py on a fake ESP-NOW air, with faults injected on the air.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { EnowSim, PROFILE, master, tmpFlash } = require("./enow_sim");
const { SerialBridge, BridgeParser, encodeBridgeFrame } = require("../../built/editor/espnow/serial-bridge");
const { StickManager } = require("../../built/editor/espnow/stick");
const { StickPipe } = require("../../built/editor/espnow/espnow-pipe");
const { espnowPlugin, scanBoards, parseBeacon, bars, boardChannel } = require("../../built/editor/espnow/espnow-plugin");
const { SecureChannelLink } = require("../../built/editor/secure/channel");
const { ProfileStore } = require("../../built/editor/secure/profile");
const { LinkFileStore } = require("../../built/editor/upload/linkstore");
const { Uploader, MAIN_PY, programHeader } = require("../../built/editor/webserial/uploader");
const { autoChoice } = require("../../built/editor/transport/registry");
const { T } = require("../../built/editor/ble/protocol");
const { buildBundle } = require("../../scripts/build-runtime-bundle");

const MAC_A = "a1b2c3d4e5f6", MAC_B = "a1b2c3d4e5f7", MAC_C = "a1b2c3d4e5f8";
const sims = [];
test.after(() => sims.forEach(s => s.dispose()));

function memoryStorage(init = {}) {
    const data = new Map(Object.entries(init));
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
}

/** Starts a simulation and a StickManager on its fake serial port. */
async function rig(targets, faults) {
    const sim = await EnowSim.start(targets.map(t => ({ flash: tmpFlash(), ...t })), faults);
    sims.push(sim);
    const api = sim.serial();
    const stick = new StickManager(() => api, memoryStorage());
    const profile = new ProfileStore(memoryStorage({ "espblocks.profile": JSON.stringify(PROFILE) }));
    return { sim, stick, profile, targets: targets.map((t, i) => ({ ...t, flash: sim.config[i].flash })) };
}

/** A secure link to a target through the stick. */
async function connectTo(r, mac, channel, opts = {}) {
    const bridge = await r.stick.ensure();
    const link = new SecureChannelLink(new StickPipe(bridge, mac, channel), await master(), mac, "Radio: test", { maxFrame: 200, timeoutMs: 4000, handshakeMs: 800, handshakeTries: 3, ...opts });
    await link.connect();
    return link;
}

test("serial bridge frames: CRC, resync after garbage, split reads", () => {
    const f = encodeBridgeFrame(4, new Uint8Array([1, 2, 3]));
    const p = new BridgeParser();
    const bad = f.slice(); bad[bad.length - 1] ^= 1;
    assert.deepEqual(p.push(new Uint8Array([0, 9, 0xE5])), []);
    assert.deepEqual(p.push(bad), []);
    assert.equal(p.bad, 1);
    assert.deepEqual(p.push(f.slice(0, 5)), []);
    const got = p.push(f.slice(5));
    assert.deepEqual(got.map(x => [x.type, Array.from(x.payload)]), [[4, [1, 2, 3]]]);
});

test("beacon parsing and signal bars", () => {
    const body = new Uint8Array([1, 6, ...Buffer.from("Desk 3"), 5, ...Buffer.from("abc12"), 6]);
    assert.deepEqual(parseBeacon(body), { board: 1, name: "Desk 3", fw: "abc12", channel: 6 });
    assert.equal(bars(-50), "||||");
    assert.equal(bars(-90), "....");
});

test("scan: lists only boards with the same access code, finds them on any channel, counts the others", async () => {
    const other = Buffer.alloc(32, 7).toString("hex");
    const r = await rig([
        { mac: MAC_A, name: "Desk 3", channel: 6 },
        { mac: MAC_B, name: "Shelf", channel: 11, board: "webbitv2" },
        { mac: MAC_C, name: "Neighbour", channel: 2, key: other }
    ]);
    const hello = await (await r.stick.ensure()).hello();
    assert.equal(hello.role, 1);
    assert.equal(hello.mac, "0102030405ff");
    const res = await scanBoards(await r.stick.ensure(), await master(), 1);
    assert.deepEqual(res.entries.map(e => [e.id, e.label, e.data.channel]), [[MAC_A, "Desk 3", 6], [MAC_B, "Shelf", 11]]);
    assert.match(res.entries[1].detail, /Web-bit V2, channel 11/);
    assert.equal(res.foreign, 1);
});

test("the channel to open comes from the authenticated beacon body, not from the channel the stick was on", async () => {
    const { beaconTag } = require("../../built/editor/secure/crypto");
    const m = await master();
    const body = ch => new Uint8Array([1, 3, ...Buffer.from("abc"), 2, ...Buffer.from("fw"), ch]);
    const hit = async (mac, b, hop, rssi) => ({ mac, rssi, channel: hop, body: b, tag: await beaconTag(m, mac, b) });
    // the board is on channel 1; the stick heard it while hopping on 3 (loudest), 2 and 4
    const bridge = { scan: async () => [await hit("a1b2c3d4e5f6", body(1), 2, -60), await hit("a1b2c3d4e5f6", body(1), 3, -40), await hit("a1b2c3d4e5f6", body(1), 4, -70)] };
    let res = await scanBoards(bridge, m, 1);
    assert.equal(res.entries[0].data.channel, 1);
    assert.match(res.entries[0].detail, /channel 1,/);
    // an authentic beacon with an impossible channel (142 was seen once on the bench) loses against a valid one ...
    bridge.scan = async () => [await hit("a1b2c3d4e5f6", body(142), 3, -30), await hit("a1b2c3d4e5f6", body(1), 3, -50)];
    res = await scanBoards(bridge, m, 1);
    assert.equal(res.entries[0].data.channel, 1);
    // ... and when no beacon of the board is usable the hop channel is the fallback
    bridge.scan = async () => [await hit("a1b2c3d4e5f6", body(142), 5, -30)];
    res = await scanBoards(bridge, m, 1);
    assert.equal(res.entries[0].data.channel, 5);
    // a forged beacon (tag of another access code) is not listed
    bridge.scan = async () => [{ ...(await hit("a1b2c3d4e5f6", body(6), 6, -30)), tag: new Uint8Array(16) }];
    res = await scanBoards(bridge, m, 1);
    assert.equal(res.entries.length, 0);
    assert.equal(res.foreign, 1);
    assert.equal(boardChannel([7, 7, 3, 0, 99], 9), 7);
});

test("a scan that heard nothing is repeated once with a longer listening time", async () => {
    const calls = [];
    const bridge = { scan: async (sweeps, dwell) => { calls.push([sweeps, dwell]); return []; } };
    const res = await scanBoards(bridge, await master(), 3);
    assert.deepEqual(calls, [[3, undefined], [3, 100]]);
    assert.deepEqual(res.entries, []);
    calls.length = 0;
    bridge.scan = async (sweeps, dwell) => { calls.push(dwell); return dwell === 100 ? [] : [{ mac: "aabbccddeeff", rssi: -50, channel: 1, body: new Uint8Array(3), tag: new Uint8Array(16) }]; };
    await scanBoards(bridge, await master(), 3);
    assert.deepEqual(calls, [undefined]);                    // something was heard: no second scan
});

test("a port that is not a radio stick is refused with a clear message", async () => {
    const { SilentTransport } = require("./helpers");
    const port = { readable: new ReadableStream({ start() { } }), writable: new WritableStream({ write() { } }), open: async () => { }, close: async () => { }, getInfo: () => ({}) };
    const stick = new StickManager(() => ({ getPorts: async () => [port], requestPort: async () => port }), memoryStorage());
    const orig = SerialBridge.prototype.hello;
    SerialBridge.prototype.hello = function () { return Promise.reject(new Error("silent")); };
    try {
        await assert.rejects(stick.ensure(), /not a radio stick/);
    } finally { SerialBridge.prototype.hello = orig; }
    assert.ok(SilentTransport);
});

test("a stick that is still booting after the port was opened is found by the repeated HELLO", async () => {
    // fake serial transport: the first two HELLO frames are lost (the stick boots), the third one is answered
    let hellos = 0, handler = null;
    const transport = {
        setDataHandler: h => { handler = h; },
        write: async data => {
            if (data[4] !== 1) return;                                   // frame type byte of a HELLO request
            if (++hellos === 3) handler(encodeBridgeFrame(0x81, new Uint8Array([1, 1, 6, 1, 2, 3, 4, 5, 6, ...Buffer.from("v1")])));
        },
        close: async () => { }
    };
    const info = await new SerialBridge(transport).hello();
    assert.equal(hellos, 3);
    assert.equal(info.role, 1);
    assert.equal(info.mac, "010203040506");
});

test("a port that never answers HELLO is given up after three tries", async () => {
    let hellos = 0;
    const transport = { setDataHandler: () => { }, write: async () => { hellos++; }, close: async () => { } };
    await assert.rejects(new SerialBridge(transport).hello(), /did not answer/);
    assert.equal(hellos, 3);
});

test("full upload through the stick: runtime + program arrive intact, the board restarts and answers again", { timeout: 120000 }, async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }]);
    const flash = r.targets[0].flash;
    const bundle = buildBundle();
    const link = await connectTo(r, MAC_A, 6, { timeoutMs: 15000 });
    const store = new LinkFileStore(link);
    const logs = [];
    await new Uploader(store, "", m => logs.push(m)).upload("basic.show_string('hi')\n", "iotbit", bundle);
    for (const rel of Object.keys(bundle.files)) assert.equal(fs.readFileSync(path.join(flash, "lib/espbits", rel), "utf8"), bundle.files[rel], rel);
    assert.equal(fs.readFileSync(path.join(flash, "lib/espbits/VERSION"), "utf8"), bundle.version);
    assert.equal(fs.readFileSync(path.join(flash, "program.py"), "utf8"), programHeader("iotbit") + "basic.show_string('hi')\n");
    assert.equal(fs.readFileSync(path.join(flash, "main.py"), "utf8"), MAIN_PY);
    assert.ok(!fs.readdirSync(path.join(flash, "lib/espbits")).some(n => n.endsWith(".part")));
    assert.ok(!link.connected);
    // the board restarted (fresh session state): a new handshake works and a second upload skips the runtime
    await link.reconnect(10000);
    await link.sayHello();
    const store2 = new LinkFileStore(link);
    const logs2 = [];
    await new Uploader(store2, "", m => logs2.push(m)).upload("pass\n", "iotbit", bundle);
    assert.ok(logs2.includes("runtime is up to date"), logs2.join("|"));
});

test("lost, duplicated and corrupted secure messages are repaired by the transfer protocol", { timeout: 120000 }, async () => {
    // message numbers count every secure message to the board: 1 HS1, 2 HELLO, 3 BEGIN, 4 STAT, 5 FILE_BEGIN, 6.. DATA
    for (const fault of ["lose", "duplicate", "corrupt"]) {
        const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }], { [fault]: [17] });
        const link = await connectTo(r, MAC_A, 6);
        const store = new LinkFileStore(link);
        const retries = [];
        store.onProgress = m => retries.push(m);
        const big = "x = 1\n".repeat(1500);
        await new Uploader(store, "", () => { }).upload(big, "iotbit", { version: "v", files: {} });
        assert.equal(fs.readFileSync(path.join(r.targets[0].flash, "program.py"), "utf8"), programHeader("iotbit") + big, fault);
        if (fault !== "duplicate") assert.ok(retries.some(m => /retrying/.test(m)), fault + ": " + retries.join("|"));
        assert.ok(!fs.existsSync(path.join(r.targets[0].flash, "program.py.part")));
    }
});

test("a lost LAST frame of a DATA window (nothing follows it) is asked for again with a sync frame", { timeout: 120000 }, async () => {
    // secure message 20 is the 8th DATA frame of the first window of the program file (see the numbering above)
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }], { lose: [20] });
    const link = await connectTo(r, MAC_A, 6, { ackWaitMs: 400 });
    const big = "y = 2\n".repeat(1500);
    await new Uploader(new LinkFileStore(link), "", () => { }).upload(big, "iotbit", { version: "v", files: {} });
    assert.equal(fs.readFileSync(path.join(r.targets[0].flash, "program.py"), "utf8"), programHeader("iotbit") + big);
});

test("a different access code gets no answer and a clear message", async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }]);
    const bridge = await r.stick.ensure();
    const wrong = new SecureChannelLink(new StickPipe(bridge, MAC_A, 6), new Uint8Array(32), MAC_A, "Radio: Desk 3", { maxFrame: 200, handshakeMs: 400, handshakeTries: 2 });
    await assert.rejects(wrong.connect(), /did not answer.*different access code/);
});

test("the same stick starts a new session at once while its old one is alive (a lost BYE must not lock it out)", async () => {
    // another radio gets BUSY instead: test_enow.py (test_second_editor_gets_busy_and_a_stale_session_is_taken_over)
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }]);
    const first = await connectTo(r, MAC_A, 6);
    await first.sayHello();                                  // the first DATA establishes the session on the board
    const second = await connectTo(r, MAC_A, 6);             // same stick = same sender address: replaces the first session
    await second.sayHello();
    second.disconnect();
});

test("a lost request is sent again by the editor and answered once", async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }], { lose: [2] });     // message 1 = HS1, 2 = the HELLO request
    const link = await connectTo(r, MAC_A, 6, { repeatMs: 300, timeoutMs: 5000 });
    const t0 = Date.now();
    await link.sayHello();
    assert.ok(Date.now() - t0 >= 250 && Date.now() - t0 < 2500, "answered after one repeat");
    link.disconnect();
});

test("a lost reply is answered from the board's cache when the editor repeats the request", async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }], { loseReply: [2] });   // reply 1 = HS2, 2 = the HELLO reply
    const link = await connectTo(r, MAC_A, 6, { repeatMs: 300, timeoutMs: 5000 });
    await link.sayHello();
    link.disconnect();
});

test("a repeat sends the request itself, not a frame that was sealed after it", async () => {
    // the HELLO request (message 2) and a PING sent right after it (message 3) are both lost: the repeat must be the HELLO
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }], { lose: [2, 3] });
    const link = await connectTo(r, MAC_A, 6, { repeatMs: 300, timeoutMs: 5000 });
    const hello = link.sayHello();
    await new Promise(res => setTimeout(res, 60));
    await link.send(T.PING);
    await hello;
    link.disconnect();
});

test("without repeats the same lost reply is a timeout (the behaviour of the old editor)", async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }], { loseReply: [2] });
    const link = await connectTo(r, MAC_A, 6, { timeoutMs: 1500 });
    await assert.rejects(link.sayHello(), /Timeout while greeting/);
    link.disconnect();
});

test("a new editor with a board of release 0.7.3: a lost request is repaired, a lost reply still ends in the old timeout", async () => {
    let r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }], { oldBoard: true, lose: [2] });
    let link = await connectTo(r, MAC_A, 6, { repeatMs: 300, timeoutMs: 3000 });
    await link.sayHello();
    link.disconnect();
    r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }], { oldBoard: true, loseReply: [2] });
    link = await connectTo(r, MAC_A, 6, { repeatMs: 300, timeoutMs: 2000 });
    await assert.rejects(link.sayHello(), /Timeout while greeting/);
    link.disconnect();
});

test("a whole upload survives lost requests and lost replies with repeats; every file arrives once and intact", { timeout: 180000 }, async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }], { lose: [5, 9, 14, 22], loseReply: [4, 8, 13, 21, 30] });
    const flash = r.targets[0].flash;
    const bundle = buildBundle();
    const link = await connectTo(r, MAC_A, 6, { repeatMs: 400, timeoutMs: 8000 });
    await new Uploader(new LinkFileStore(link), "", () => { }).upload("basic.show_string('hi')\n", "iotbit", bundle);
    for (const rel of Object.keys(bundle.files)) assert.equal(fs.readFileSync(path.join(flash, "lib/espbits", rel), "utf8"), bundle.files[rel], rel);
    assert.equal(fs.readFileSync(path.join(flash, "program.py"), "utf8"), programHeader("iotbit") + "basic.show_string('hi')\n");
});

test("a lost reply to FINISH is not a failure: the editor reconnects, checks the files and restarts the board again", { timeout: 120000 }, async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }], { loseFinishReply: true });
    const flash = r.targets[0].flash;
    const bundle = buildBundle();
    const link = await connectTo(r, MAC_A, 6, { repeatMs: 400, timeoutMs: 3000 });
    const notes = [];
    const store = new LinkFileStore(link);
    store.onProgress = m => notes.push(m);
    await new Uploader(store, "", () => { }).upload("basic.show_string('hi')\n", "iotbit", bundle);
    assert.ok(notes.some(m => /no answer to the restart request/.test(m)), "the confirmation path ran");
    assert.equal(fs.readFileSync(path.join(flash, "program.py"), "utf8"), programHeader("iotbit") + "basic.show_string('hi')\n");
    assert.equal(link.connected, false, "the link is closed after the restart, the next upload opens a new one");
});

test("a board that does not come back after a lost FINISH reply is reported as a failure and the link is dropped", { timeout: 120000 }, async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }], { deadAfterFinish: true });
    const link = await connectTo(r, MAC_A, 6, { repeatMs: 300, timeoutMs: 1500, handshakeMs: 300, handshakeTries: 2 });
    const store = new LinkFileStore(link);
    store.restartConfirmMs = 3000;
    await assert.rejects(new Uploader(store, "", () => { }).upload("basic.show_string('hi')\n", "iotbit", buildBundle()), /did not confirm the restart/);
    assert.equal(link.connected, false);
});

test("without repeats (a transport that does not lose frames) a FINISH timeout stays a failure and drops the link", { timeout: 120000 }, async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }], { loseFinishReply: true });
    const link = await connectTo(r, MAC_A, 6, { timeoutMs: 1500 });
    await assert.rejects(new Uploader(new LinkFileStore(link), "", () => { }).upload("basic.show_string('hi')\n", "iotbit", buildBundle()), /Timeout while restarting the board/);
    assert.equal(link.connected, false);
});

test("the replay window accepts a recorded answer that arrives after a newer message, once, and nothing old or seen", async () => {
    const { SecureChannelLink: Link } = require("../../built/editor/secure/channel");
    const link = new Link({ onMessage: null, onClose: null, open: async () => { }, send: async () => { }, close() { } }, await master(), MAC_A, "x", { maxFrame: 200 });
    assert.equal(link.acceptSeq(1), true);
    assert.equal(link.acceptSeq(3), true);          // 2 was lost ...
    assert.equal(link.acceptSeq(2), true);          // ... and arrives late (the board's cached answer)
    assert.equal(link.acceptSeq(2), false);         // once only
    assert.equal(link.acceptSeq(3), false);
    for (let i = 4; i <= 40; i++) link.acceptSeq(i);
    assert.equal(link.acceptSeq(10), false);        // older than the window
    assert.equal(link.acceptSeq(41), true);
});

test("a request that is slower than the repeat time still gets the whole timeout", async () => {
    const { SecureChannelLink: Link } = require("../../built/editor/secure/channel");
    // no board ever answers: the request ends after timeoutMs (not earlier), and the message was repeated 3 times
    const sent = [];
    const pipe = { onMessage: null, onClose: null, open: async () => { }, send: async m => { sent.push(m); }, close() { } };
    const link = new Link(pipe, await master(), MAC_A, "x", { maxFrame: 200, timeoutMs: 1500, repeatMs: 100, handshakeMs: 10, handshakeTries: 1 });
    link.keys = null;
    // a link with an established session is needed: reuse the real handshake against a stub is overkill, so drive the repeat logic directly
    link.connected = true;
    link.repeatLast = async () => { sent.push("repeat"); return true; };
    link.send = async () => { };
    const t0 = Date.now();
    await assert.rejects(link.request(0x01, new Uint8Array(0), "greeting the board"), /Timeout while greeting/);
    assert.ok(Date.now() - t0 >= 1400, "waited the whole timeout");
    assert.equal(sent.filter(x => x === "repeat").length, 3);
});

test("after the stick was unplugged the next use opens it again instead of failing on the dead port", async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }]);
    const first = await r.stick.ensure();
    await first.hello();
    r.sim.unplug();
    await new Promise(res => setTimeout(res, 100));                 // the read loop notices
    await assert.rejects(r.stick.ensure(), /radio stick is not connected/);   // still unplugged: a clear message, not "Could not connect to the board"
    r.sim.replug();
    const again = await r.stick.ensure();                           // plugged in again: a fresh connection
    assert.notEqual(again, first);
    assert.equal((await again.hello()).role, 1);
});

test("a link that is running when the stick is unplugged ends at once with a clear error", async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }]);
    const link = await connectTo(r, MAC_A, 6, { timeoutMs: 5000 });
    await link.sayHello();
    const lostFired = new Promise(res => { link.onDisconnect = res; });
    r.sim.unplug();
    await lostFired;
    assert.equal(link.connected, false);
    await assert.rejects(link.sayHello(), /connection to the board was lost/);
});

test("plugin: discover + open, picks the board, uploads; a moved board is searched again", { timeout: 120000 }, async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3", channel: 6 }]);
    const plugin = espnowPlugin({ profile: r.profile, stick: r.stick, linkOptions: { handshakeMs: 500, handshakeTries: 2, timeoutMs: 5000 } });
    const env = { board: "iotbit", boardTitle: "iot:bit", nav: { serial: {} }, storage: null, profile: r.profile };
    const logs = [];
    const ui = { log: m => logs.push(m), status() { }, pickTarget: async () => null, askPin: async () => null };
    const found = await plugin.discover(env, ui);
    assert.equal(found.entries.length, 1);
    // pretend the board was heard on channel 3 (it moved): the first connect fails, the search finds channel 6
    const stale = { ...found.entries[0], data: { channel: 3 } };
    const conn = await plugin.open(env, stale, ui);
    assert.equal(conn.id, "espnow");
    assert.equal(conn.label, "Radio: Desk 3");
    assert.ok(logs.some(m => /searching on all channels/.test(m)));
    await new Uploader(conn.store, conn.uploadRoot, () => { }).upload("pass\n", "iotbit", { version: "v", files: {} });
    await conn.afterUpload();                                // restart + new handshake + HELLO
    assert.ok(conn.alive());
    await conn.close();
});

test("plugin availability: boards, Web Serial, access code and stick decide ready / needs setup / unavailable", async () => {
    const stickKnown = memoryStorage({ "espblocks.stick": "{}" });
    const withProfile = new ProfileStore(memoryStorage({ "espblocks.profile": JSON.stringify(PROFILE) }));
    const mk = (profile, storage) => espnowPlugin({ profile, stick: new StickManager(() => null, storage) });
    const env = (board, serial) => ({ board, boardTitle: board, nav: serial ? { serial: {} } : {}, storage: null, profile: withProfile });
    assert.equal(mk(withProfile, stickKnown).availability(env("iotbit", true)).state, "ready");
    assert.equal(mk(withProfile, stickKnown).availability(env("webbitv2", true)).state, "ready");
    assert.equal(mk(withProfile, stickKnown).availability(env("other", true)).state, "unavailable");
    assert.match(mk(withProfile, stickKnown).availability(env("iotbit", false)).reason, /Web Serial/);
    assert.match(mk(new ProfileStore(memoryStorage()), stickKnown).availability(env("iotbit", true)).reason, /access code/);
    assert.match(mk(withProfile, memoryStorage()).availability(env("iotbit", true)).reason, /radio stick/);
    assert.equal(mk(withProfile, memoryStorage()).availability(env("iotbit", true)).state, "needs-setup");
});

test("autoChoice: USB only stays USB, a ready wireless transport asks, a remembered choice wins", () => {
    const p = id => ({ id, label: id });
    const mk = (usb, ble, enow) => [
        { plugin: p("usb"), availability: { state: usb } },
        { plugin: p("ble"), availability: { state: ble, configured: ble === "ready" } },
        { plugin: p("espnow"), availability: { state: enow, configured: enow === "ready" } }];
    assert.equal(autoChoice(mk("ready", "needs-setup", "needs-setup"), null).id, "usb");
    assert.equal(autoChoice(mk("ready", "ready", "needs-setup"), null), null);
    assert.equal(autoChoice(mk("ready", "ready", "ready"), null), null);
    assert.equal(autoChoice(mk("unavailable", "ready", "needs-setup"), null).id, "ble");
    assert.equal(autoChoice(mk("ready", "ready", "ready"), "espnow").id, "espnow");
    assert.equal(autoChoice(mk("ready", "ready", "ready"), "gone"), null);
});
