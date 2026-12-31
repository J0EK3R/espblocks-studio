// devices.test.js - the device list (task 224): DeviceStore merge rules and persistence, the BLE HELLO board id, presence
// recording against the real MQTT board code, and the multi-upload scheduler with fake plugins (lanes, limits, isolation,
// retry on the next transport, timeouts). Needs `npm run build` first (uses built/editor).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { DeviceStore, DEVICES_KEY, MAX_DEVICES, ago } = require("../../built/editor/devices/device-store");
const { buildJobs, runUploads, targetFor, TRANSPORT_LIMITS, UploadControl, CancelledError } = require("../../built/editor/devices/multi-upload");
const { usbPortKeys, recordMqttPresence } = require("../../built/editor/devices/presence");
const { parseHello } = require("../../built/editor/ble/protocol");
const { scanPresence } = require("../../built/editor/mqtt/mqtt-plugin");
const { MqttSim, PROFILE, master } = require("./mqtt_sim");

const A = "a1b2c3d4e5f6", B = "a1b2c3d4e5f7";

function memoryStorage(init = {}) {
    const data = new Map(Object.entries(init));
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k), data };
}
/** A store with a controllable clock. */
function store(storage = memoryStorage()) {
    const clock = { t: 1000 };
    const s = new DeviceStore(storage, () => clock.t);
    return { s, clock, storage };
}

test("one board seen over WiFi and radio is ONE device with both transports", () => {
    const { s } = store();
    s.observe({ transport: "mqtt", id: A, name: "Desk 3", boardTitle: "Fox:bit", fw: "f1" });
    s.observe({ transport: "espnow", id: A.toUpperCase(), name: "Desk 3", data: { channel: 6 } });
    const list = s.list();
    assert.equal(list.length, 1);
    assert.deepEqual(Object.keys(list[0].transports).sort(), ["espnow", "mqtt"]);
    assert.equal(list[0].boardTitle, "Fox:bit");
    assert.equal(list[0].transports.espnow.data.channel, 6);
});

test("Bluetooth without an id stays provisional and merges only when one connection shows the id with that exact device name", () => {
    const { s } = store();
    s.observe({ transport: "ble", bleName: "ESPBlocks-F6F6", online: null });
    s.observe({ transport: "ble", bleName: "Custom", online: null });
    assert.equal(s.list().length, 2);
    s.observe({ transport: "mqtt", id: A, name: "ESPBlocks-A1B2" });
    assert.equal(s.list().length, 3);
    s.observe({ transport: "mqtt", id: "00000000f6f6", name: "x" });             // same last 4 digits as the provisional default name: NO merge (review B3)
    assert.equal(s.list().length, 4);
    s.observe({ transport: "ble", id: B, bleName: "Custom", online: null });     // the id arrives with the exact name
    assert.equal(s.list().length, 4);
    assert.equal(s.get(B).transports.ble.data.name, "Custom");
    assert.ok(s.get("ble:ESPBlocks-F6F6"), "the provisional entry is still its own row");
});

test("B3 probe: the Bluetooth name (built from the Bluetooth MAC) never attaches to a board whose base MAC ends in the same digits", () => {
    const { s } = store();
    s.observe({ transport: "mqtt", id: "a1b2c3d4e5f0", name: "Real" });
    s.observe({ transport: "mqtt", id: "a1b2c3d4e5f2", name: "Other" });
    s.observe({ transport: "ble", bleName: "ESPBlocks-E5F2", online: null });    // really Real's Bluetooth MAC (base + 2)
    assert.equal(s.list().length, 3);
    assert.equal(s.get("a1b2c3d4e5f2").transports.ble, undefined, "the other board must not get a Bluetooth route that leads to Real");
    assert.equal(s.get("a1b2c3d4e5f0").transports.ble, undefined);
    assert.ok(s.get("ble:ESPBlocks-E5F2"));
});

test("status, last seen and the best transport follow the order WiFi, radio, Bluetooth, USB and a pinned choice", () => {
    const { s, clock } = store();
    s.observe({ transport: "usb", id: A, name: "d" });
    s.observe({ transport: "ble", id: A, bleName: "ESPBlocks-F6F6", online: null });
    s.observe({ transport: "espnow", id: A, name: "d" });
    s.observe({ transport: "mqtt", id: A, name: "d" });
    const d = s.get(A);
    assert.equal(s.status(d), "online");
    assert.equal(s.bestTransport(d), "mqtt");
    s.setOnline(A, "mqtt", false);
    assert.equal(s.bestTransport(d), "espnow");
    s.prefer(A, "usb");
    assert.equal(s.bestTransport(d), "usb");
    s.setOnline(A, "usb", false);
    assert.equal(s.bestTransport(d), "espnow", "a pinned transport that is known to be away is not used");
    s.sweep("espnow", []);
    assert.equal(s.bestTransport(d), "ble", "Bluetooth state is unknown, which is still usable");
    s.sweep("mqtt", []);
    assert.equal(s.status(d), "unknown", "an unknown transport keeps the device from being offline");
    s.setOnline(A, "ble", false);
    assert.equal(s.status(d), "offline");
    assert.equal(s.bestTransport(d), null);
    clock.t = 5000;
    s.observe({ transport: "mqtt", id: A, name: "d" });
    assert.equal(d.lastSeen, 5000);
    s.observe({ transport: "mqtt", id: A, online: false });                       // seen offline: no new last seen
    assert.equal(d.lastSeen, 5000);
});

test("sweep marks unseen boards offline; rename, remove and selection work; a removed board returns when seen again", () => {
    const { s } = store();
    s.observe({ transport: "mqtt", id: A, name: "One" });
    s.observe({ transport: "mqtt", id: B, name: "Two" });
    s.sweep("mqtt", [A]);
    assert.equal(s.status(s.get(B)), "offline");
    s.rename(A, "  Desk  ");
    assert.equal(s.displayName(s.get(A)), "Desk");
    s.rename(A, "");
    assert.equal(s.displayName(s.get(A)), "One");
    s.select([A, B, A, "nope"]);
    assert.deepEqual(s.selected(), [A, B]);
    s.toggle(A, false);
    assert.deepEqual(s.selected(), [B]);
    s.remove(B);
    assert.deepEqual(s.selected(), []);
    assert.equal(s.list().length, 1);
    s.observe({ transport: "mqtt", id: B, name: "Two" });
    assert.equal(s.list().length, 2);
});

test("the registry survives a reload, tolerates corrupt storage and keeps no secrets", () => {
    const st = memoryStorage();
    const { s } = store(st);
    s.observe({ transport: "mqtt", id: A, name: "One", data: { channel: "1a2b3c4d", root: "espblocks" } });
    s.rename(A, "Alias");
    s.select([A]);
    s.learnUsbPort("1a86:7523#0", A);
    const again = new DeviceStore(st);
    assert.equal(again.displayName(again.get(A)), "Alias");
    assert.deepEqual(again.selected(), [A]);
    assert.equal(again.usbDevice("1a86:7523#0"), A);
    const raw = st.data.get(DEVICES_KEY);
    assert.ok(!/pin|key|password|secret/i.test(raw.replace(/espblocks/g, "")), "no secret-like field is stored: " + raw);
    for (const bad of ["{", "null", '{"v":2,"devices":[]}', '{"v":1,"devices":[1,{"id":3}]}', '{"v":1}']) {
        const broken = new DeviceStore(memoryStorage({ [DEVICES_KEY]: bad }));
        assert.deepEqual(broken.list(), [], bad);
    }
    const blocked = new DeviceStore({ getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { } });
    blocked.observe({ transport: "mqtt", id: A, name: "x" });
    assert.equal(blocked.list().length, 1);
});

test("USB presence that did not change tells no listener (an open Devices panel is not redrawn under the user's finger)", () => {
    const { s } = store();
    s.observe({ transport: "usb", id: A, data: { portKey: "1a86:7523#0" } });
    s.learnUsbPort("1a86:7523#0", A);
    s.usbPresent([]);
    let calls = 0;
    s.onChange(() => { calls++; });
    s.usbPresent([]);
    assert.equal(calls, 0, "same state again: silent");
    s.usbPresent(["1a86:7523#0"]);
    assert.equal(calls, 1, "a real change still notifies");
});

test("USB: a port key never makes a board online; a plugged-in port is only 'maybe', no port with the key is away", () => {
    const { s } = store();
    s.observe({ transport: "usb", id: A, data: { portKey: "1a86:7523#0" } });
    s.observe({ transport: "usb", id: B, data: { portKey: "1a86:7523#1" } });
    s.learnUsbPort("1a86:7523#0", A);
    s.learnUsbPort("1a86:7523#1", B);
    s.usbPresent([]);
    assert.equal(s.get(A).transports.usb.online, false);
    // review B1 probe: A is unplugged, so B's cable is now #0 - A must NOT look online
    s.usbPresent(["1a86:7523#0"]);
    assert.notEqual(s.get(A).transports.usb.online, true, "an index alone is no proof");
    assert.equal(s.get(B).transports.usb.online, false, "no port #1 any more");
    assert.deepEqual(usbPortKeys([{ getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }) }, { getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }) }, {}]),
        ["1a86:7523#0", "1a86:7523#1", "0:0#0"]);
    assert.equal(ago(0, 10), "never");
    assert.equal(ago(1000, 1000 + 5 * 60000), "5 min ago");
});

test("ids from boards and the network are validated; foreign garbage never becomes a row; the registry has a size cap", () => {
    const { s } = store();
    assert.equal(s.observe({ transport: "mqtt", id: "x".repeat(200), name: "evil" }), null);
    assert.equal(s.observe({ transport: "espnow", id: "A1B2C3D4E5F6; drop", name: "evil" }), null);
    assert.equal(s.list().length, 0);
    s.observe({ transport: "mqtt", id: "A1B2C3D4E5F6", name: "Upper" });             // upper case is normalised
    assert.ok(s.get(A));
    s.learnUsbPort("1a86:7523#0", "not-an-id");
    assert.equal(s.usbDevice("1a86:7523#0"), undefined);
    for (let i = 0; i < MAX_DEVICES + 20; i++) s.observe({ transport: "mqtt", id: String(i).padStart(12, "0"), name: "n" + i });
    assert.equal(s.list().length, MAX_DEVICES);
});

test("online states are not persisted: after a reload nothing is green before a scan (review N2)", () => {
    const { s, storage } = store();
    s.observe({ transport: "mqtt", id: A, name: "x" });
    assert.equal(s.status(s.get(A)), "online");
    const again = new DeviceStore(storage, () => 5);
    assert.equal(again.status(again.get(A)), "unknown");
    assert.equal(again.get(A).transports.mqtt.online, null);
});

test("two tabs: a change of one tab does not wipe the other tab's entries or remove what it did not touch (review N3)", () => {
    const storage = memoryStorage();
    const t1 = new DeviceStore(storage, () => 1), t2 = new DeviceStore(storage, () => 2);
    t1.observe({ transport: "mqtt", id: A, name: "one" });
    t2.observe({ transport: "mqtt", id: B, name: "two" });                            // t2 never saw A in memory
    const fresh = new DeviceStore(storage);
    assert.deepEqual(fresh.list().map(d => d.id).sort(), [A, B]);
    t1.reload();
    assert.deepEqual(t1.list().map(d => d.id).sort(), [A, B], "a tab picks up the other tab's board");
    t1.remove(A);
    t2.rename(B, "Desk");
    const fin = new DeviceStore(storage);
    assert.deepEqual(fin.list().map(d => d.id), [B], "the removed board stays removed, the rename of the other tab survives");
    assert.equal(fin.get(B).alias, "Desk");
});

test("parseHello: the board id is a trailing field; a runtime without it gives an empty id", () => {
    const enc = new TextEncoder();
    const s = t => { const b = enc.encode(t); return [b.length, ...b]; };
    const head = [1, 182, 0, ...new Array(16).fill(7), 1, 0, 0, 1, 0];
    const old = parseHello(Uint8Array.from([...head, ...s("v1"), ...s("iotbit"), ...s("salt")]));
    assert.equal(old.salt, "salt");
    assert.equal(old.boardId, "");
    const neu = parseHello(Uint8Array.from([...head, ...s("v1"), ...s("iotbit"), ...s("salt"), ...s(A)]));
    assert.equal(neu.boardId, A);
});

test("presence of real boards (board code) fills the list; a board that goes away becomes offline", { timeout: 60000 }, async () => {
    const sim = await MqttSim.start([{ mac: A, name: "Desk 3" }, { mac: B, name: "Desk 4" }]);
    try {
        const base = mac => "espblocks/1a2b3c4d/" + mac;
        await sim.waitPresence(base(A), true);
        await sim.waitPresence(base(B), true);
        const settings = { url: sim.url, boardHost: "127.0.0.1", boardPort: sim.broker.tcpPort, user: "", password: "", root: "espblocks", channel: "1a2b3c4d" };
        const { s } = store();
        const r1 = await scanPresence(settings, await master(), { clientId: "t1" }, 600);
        assert.deepEqual(r1.boards.map(b => b.id).sort(), [A, B]);
        assert.match(r1.boards[0].fw, /^[0-9a-f]*$/);
        recordMqttPresence(s, r1, settings);
        assert.equal(s.list().length, 2);
        assert.equal(s.get(A).name, "Desk 3");
        assert.equal(s.get(A).boardTitle, "iot:bit");
        sim.power(B, false);
        await sim.waitPresence(base(B), false);
        const r2 = await scanPresence(settings, await master(), { clientId: "t2" }, 600);
        recordMqttPresence(s, r2, settings);
        assert.equal(s.status(s.get(B)), "offline");
        assert.equal(s.status(s.get(A)), "online");
        const wrong = await scanPresence(settings, new Uint8Array(32), { clientId: "t3" }, 600);
        assert.deepEqual(wrong.boards, [], "boards of another access code never reach the list");
    } finally { await sim.dispose(); }
});

// ---- multi-upload scheduler with fake plugins ------------------------------------------------------------------------

/** A fake plugin: `script(target)` returns { delay, openError, uploadError, afterError }; it records concurrency. */
function fakePlugin(id, script = () => ({}), counters = { now: 0, max: 0, order: [] }) {
    return {
        counters,
        id, label: id,
        availability: () => ({ state: "ready" }),
        async open(_env, target, ui) {
            const sc = script(target);
            counters.now++; counters.max = Math.max(counters.max, counters.now); counters.order.push(target.id);
            const release = () => { counters.now--; };
            try {
                if (sc.delay) await new Promise(r => setTimeout(r, sc.delay));
                if (sc.openError) throw new Error(sc.openError);
                if (sc.hang) await new Promise(() => { });
            } catch (e) { release(); throw e; }
            ui.log("opened " + target.id);
            return {
                id, label: id, store: { sc }, uploadRoot: "", alive: () => true, attachConsole() { }, stopProgram: async () => { }, resetBoard: async () => { },
                afterUpload: async () => { if (sc.afterError) throw new Error(sc.afterError); },
                close: async () => { release(); }
            };
        }
    };
}

/** Registry with devices; `ids` = [id, transports...]. */
function listOf(spec) {
    const { s } = store();
    for (const [id, ...ts] of spec) for (const t of ts) s.observe({ transport: t, id, name: "Dev " + id.slice(-2), data: t === "espnow" ? { channel: 4 } : t === "ble" ? { name: "ESPBlocks-" + id.slice(-4).toUpperCase() } : undefined, online: t === "ble" ? null : true });
    return s;
}
const deps = (plugins, extra = {}) => {
    const states = [];
    return {
        states, plugin: id => plugins[id], env: () => ({}), onState: st => states.push(st),
        upload: async (conn, log) => { log("sending"); if (conn.store.sc.uploadError) throw new Error(conn.store.sc.uploadError); },
        ...extra
    };
};

test("multi-upload: WiFi boards run in parallel (limit 4), radio boards one at a time, lanes at the same time", async () => {
    const ids = ["000000000001", "000000000002", "000000000003", "000000000004", "000000000005", "000000000006"];
    const s = listOf(ids.map(i => [i, "mqtt"]).concat([["0000000000e1", "espnow"], ["0000000000e2", "espnow"]]));
    const mqtt = fakePlugin("mqtt", () => ({ delay: 60 })), radio = fakePlugin("espnow", () => ({ delay: 30 }));
    const d = deps({ mqtt, espnow: radio });
    const res = await runUploads(buildJobs(s, s.list().map(x => x.id)), d);
    assert.ok(res.every(r => r.status === "done"), JSON.stringify(res.map(r => [r.name, r.status, r.message])));
    assert.equal(mqtt.counters.max, TRANSPORT_LIMITS.mqtt, "WiFi: 4 at once");
    assert.equal(radio.counters.max, 1, "radio: one at a time");
});

test("multi-upload: one failing, one throwing at open, one hanging and one without any route do not stop the others", async () => {
    const s = listOf([["000000000001", "mqtt"], ["000000000002", "mqtt"], ["000000000003", "mqtt"], ["000000000004", "mqtt"], ["000000000005", "mqtt"]]);
    s.setOnline("000000000005", "mqtt", false);                                   // away everywhere: no way to reach it
    const scripts = { "000000000002": { uploadError: "disk full" }, "000000000003": { openError: "did not answer" }, "000000000004": { hang: true } };
    const mqtt = fakePlugin("mqtt", t => scripts[t.id] || {});
    const d = deps({ mqtt }, { timeoutMs: 300 });
    const res = await runUploads(buildJobs(s, s.list().map(x => x.id).sort()), d);
    const by = Object.fromEntries(res.map(r => [r.deviceId, r]));
    assert.equal(by["000000000001"].status, "done");
    assert.equal(by["000000000002"].status, "failed");
    assert.match(by["000000000002"].message, /disk full/);
    assert.match(by["000000000003"].message, /did not answer/);
    assert.match(by["000000000004"].message, /timed out/);
    assert.match(by["000000000005"].message, /no known way/);
    assert.equal(mqtt.counters.now, 1, "only the hung one never released its slot; every other connection was closed");
    assert.ok(d.states.some(x => x.deviceId === "000000000001" && x.status === "uploading"));
    assert.ok(by["000000000001"].log.includes("sending"));
});

test("multi-upload: a failed device is tried once more over the next transport WITHOUT a chooser; Bluetooth / USB are never an automatic retry", async () => {
    const s = listOf([["000000000001", "mqtt", "espnow"], ["000000000002", "mqtt", "ble"]]);
    const mqtt = fakePlugin("mqtt", () => ({ openError: "broker down" })), radio = fakePlugin("espnow"), ble = fakePlugin("ble");
    const clicks = [];
    const d = deps({ mqtt, espnow: radio, ble }, { gesture: async (job, t) => { clicks.push([job.name, t]); } });
    const res = await runUploads(buildJobs(s, ["000000000001", "000000000002"]), d);
    const by = Object.fromEntries(res.map(r => [r.deviceId, r]));
    assert.equal(by["000000000001"].status, "done");
    assert.equal(by["000000000001"].retried, true);
    assert.equal(by["000000000001"].transport, "espnow");
    assert.equal(by["000000000002"].status, "failed", "review B5: a WiFi board with a Bluetooth entry does not suddenly ask for a chooser");
    assert.equal(by["000000000002"].retried, false);
    assert.deepEqual(clicks, [], "no click was asked for");
});

test("multi-upload: Bluetooth as the FIRST way waits for the user's click (and only then)", async () => {
    const s = listOf([["000000000001", "ble"]]);
    const ble = fakePlugin("ble");
    const clicks = [];
    const [r] = await runUploads(buildJobs(s, ["000000000001"]), deps({ ble }, { gesture: async (job, t) => { clicks.push([job.name, t]); } }));
    assert.equal(r.status, "done");
    assert.deepEqual(clicks, [["Dev 01", "ble"]]);
});

test("B4 probe: a timed-out attempt is cancelled and its connection closed BEFORE the retry; never two uploads at once on one board", async () => {
    const s = listOf([["000000000001", "mqtt", "espnow"]]);
    const active = { now: 0, max: 0 };
    const mk = id => ({
        id, label: id, availability: () => ({ state: "ready" }),
        async open(_e, target) {
            let closed = null;
            const gone = new Promise((_, rej) => { closed = rej; });
            return { id, label: id, store: { gone }, uploadRoot: "", alive: () => true, attachConsole() { }, stopProgram: async () => { }, resetBoard: async () => { },
                afterUpload: async () => { }, close: async () => { closed(new Error("connection closed")); } };
        }
    });
    const d = deps({ mqtt: mk("mqtt"), espnow: mk("espnow") }, {
        timeoutMs: 50,
        upload: async conn => {                                                       // honours close(): the way a real link behaves
            active.now++; active.max = Math.max(active.max, active.now);
            try { await Promise.race([conn.store.gone, new Promise(r => setTimeout(r, conn.id === "mqtt" ? 400 : 5))]); }
            finally { active.now--; }
        }
    });
    const [r] = await runUploads(buildJobs(s, ["000000000001"]), d);
    assert.equal(active.max, 1, "two uploads were active on one board at the same time");
    assert.equal(r.status, "done");
    assert.equal(r.transport, "espnow");
    assert.equal(r.retried, true);
});

test("B4: an attempt that cannot be stopped marks its board stuck: no retry, the others go on", async () => {
    const s = listOf([["000000000001", "mqtt", "espnow"], ["000000000002", "mqtt"]]);
    const stuck = { id: "mqtt", label: "mqtt", availability: () => ({ state: "ready" }),
        async open(_e, target) {
            return { id: "mqtt", label: "mqtt", store: { neverStops: true }, uploadRoot: "", alive: () => true, attachConsole() { }, stopProgram: async () => { }, resetBoard: async () => { },
                afterUpload: async () => { }, close: () => new Promise(() => { }) };       // close never ends
        } };
    const ok = fakePlugin("mqtt");
    const radio = fakePlugin("espnow");
    const plugins = { mqtt: { ...ok, open: (e, t, u) => t.id === "000000000001" ? stuck.open(e, t, u) : ok.open(e, t, u) }, espnow: radio };
    const d = deps(plugins, { timeoutMs: 40, settleMs: 40, upload: async conn => { if (conn.store.neverStops) await new Promise(r => setTimeout(r, 1000)); } });
    const res = await runUploads(buildJobs(s, ["000000000001", "000000000002"]), d);
    const by = Object.fromEntries(res.map(r => [r.deviceId, r]));
    assert.equal(by["000000000001"].status, "failed");
    assert.match(by["000000000001"].message, /timed out|could not be stopped/);
    assert.equal(radio.counters.order.length, 0, "a board whose attempt may still write is not touched again");
    assert.equal(by["000000000002"].status, "done");
});

test("B4: a failed attempt whose close() hangs marks the board stuck whichever timer ends first: no retry (inner finishes before the outer limit)", async () => {
    const s = listOf([["000000000001", "mqtt", "espnow"]]);
    const hanging = { id: "mqtt", label: "mqtt", availability: () => ({ state: "ready" }),
        async open() {
            return { id: "mqtt", label: "mqtt", store: { sc: {} }, uploadRoot: "", alive: () => true, attachConsole() { }, stopProgram: async () => { }, resetBoard: async () => { },
                afterUpload: async () => { }, close: () => new Promise(() => { }) };       // close never ends
        } };
    const radio = fakePlugin("espnow");
    // the upload fails after 10 ms: the inner attempt ends after 10 + settleMs (50 ms), long before the outer limit (timeoutMs + settleMs = 2040 ms)
    const d = deps({ mqtt: hanging, espnow: radio }, { timeoutMs: 2000, settleMs: 40, upload: async () => { await new Promise(r => setTimeout(r, 10)); throw new Error("link lost"); } });
    const [r] = await runUploads(buildJobs(s, ["000000000001"]), d);
    assert.equal(r.status, "failed");
    assert.equal(r.retried, false);
    assert.match(r.message, /link lost.*could not be stopped/);
    assert.equal(radio.counters.order.length, 0, "a board whose connection never closed is not written to over the next transport");
});

test("B4: a successful upload whose close() hangs still ends as done (no retry needed, nothing stuck in the result)", async () => {
    const s = listOf([["000000000001", "mqtt", "espnow"]]);
    const hanging = { id: "mqtt", label: "mqtt", availability: () => ({ state: "ready" }),
        async open() {
            return { id: "mqtt", label: "mqtt", store: { sc: {} }, uploadRoot: "", alive: () => true, attachConsole() { }, stopProgram: async () => { }, resetBoard: async () => { },
                afterUpload: async () => { }, close: () => new Promise(() => { }) };
        } };
    const radio = fakePlugin("espnow");
    const [r] = await runUploads(buildJobs(s, ["000000000001"]), deps({ mqtt: hanging, espnow: radio }, { timeoutMs: 2000, settleMs: 40 }));
    assert.equal(r.status, "done");
    assert.equal(r.transport, "mqtt");
    assert.equal(radio.counters.order.length, 0);
});

test("B5: Abort cancels running and queued devices, closes connections, releases a waiting chooser and nothing is retried", async () => {
    const s = listOf([["000000000001", "mqtt", "espnow"], ["000000000002", "mqtt"], ["000000000003", "ble"], ["000000000004", "mqtt"], ["000000000005", "mqtt"], ["000000000006", "mqtt"]]);
    const control = new UploadControl();
    const mqtt = fakePlugin("mqtt", () => ({}));
    const ble = fakePlugin("ble"), radio = fakePlugin("espnow");
    let closed = 0;
    const wrap = p => ({ ...p, open: async (...a) => { const c = await p.open(...a); const orig = c.close; c.close = async () => { closed++; return orig(); }; return c; } });
    const d = deps({ mqtt: wrap(mqtt), ble, espnow: radio }, {
        control, limits: { mqtt: 2 },
        gesture: () => new Promise(() => { }),                                         // the user never clicks
        upload: async () => { await new Promise(r => setTimeout(r, 2000)); }
    });
    const run = runUploads(buildJobs(s, s.list().map(x => x.id).sort()), d);
    await new Promise(r => setTimeout(r, 150));
    const t0 = Date.now();
    control.abort();
    const res = await run;
    assert.ok(Date.now() - t0 < 1000, "abort ends the run at once");
    assert.ok(res.every(r => r.status === "cancelled"), JSON.stringify(res.map(r => [r.name, r.status, r.message])));
    assert.equal(radio.counters.order.length, 0, "an aborted board is not retried over another transport");
    assert.equal(mqtt.counters.now, 0, "no connection stays open");
    assert.equal(closed, 2);
});

test("B5: Skip of a waiting chooser (a final CancelledError) cancels that device only, no retry", async () => {
    const s = listOf([["000000000001", "ble", "mqtt"], ["000000000002", "mqtt"]]);
    const mqtt = fakePlugin("mqtt"), ble = fakePlugin("ble");
    s.get("000000000001").preferred = "ble";
    const d = deps({ mqtt, ble }, { gesture: async () => { throw new CancelledError("skipped by you", true); } });
    const res = await runUploads(buildJobs(s, ["000000000001", "000000000002"]), d);
    const by = Object.fromEntries(res.map(r => [r.deviceId, r]));
    assert.equal(by["000000000001"].status, "cancelled");
    assert.equal(by["000000000002"].status, "done");
    assert.equal(mqtt.counters.order.filter(x => x === "000000000001").length, 0);
});

test("multi-upload: a restart that is not answered yet is a note, not a failure; targets carry what the plugins need", async () => {
    const s = listOf([["000000000001", "espnow"]]);
    const radio = fakePlugin("espnow", () => ({ afterError: "no answer" }));
    const [r] = await runUploads(buildJobs(s, ["000000000001"]), deps({ espnow: radio }));
    assert.equal(r.status, "done");
    assert.match(r.message, /no answer after the restart/);
    const dev = s.get("000000000001");
    assert.deepEqual(targetFor(dev, "espnow", "x").data, { channel: 4 });
    const b = listOf([["000000000002", "ble"]]).get("000000000002");
    assert.deepEqual(targetFor(b, "ble", "x").data, { name: "ESPBlocks-0002" });
});
