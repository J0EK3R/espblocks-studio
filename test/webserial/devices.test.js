// devices.test.js - the device list (task 224): DeviceStore merge rules and persistence, the BLE HELLO board id, presence
// recording against the real MQTT board code, and the multi-upload scheduler with fake plugins (lanes, limits, isolation,
// retry on the next transport, timeouts). Needs `npm run build` first (uses built/editor).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { DeviceStore, DEVICES_KEY, ago } = require("../../built/editor/devices/device-store");
const { buildJobs, runUploads, targetFor, TRANSPORT_LIMITS } = require("../../built/editor/devices/multi-upload");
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

test("Bluetooth without an id stays provisional and merges once the id is learned (by name or by the default name's suffix)", () => {
    const { s } = store();
    s.observe({ transport: "ble", bleName: "ESPBlocks-F6F6", online: null });
    s.observe({ transport: "ble", bleName: "Custom", online: null });
    assert.equal(s.list().length, 2);
    s.observe({ transport: "mqtt", id: A, name: "ESPBlocks-A1B2" });           // suffix a1b2 != f6f6: no merge
    assert.equal(s.list().length, 3);
    s.observe({ transport: "mqtt", id: "00000000f6f6", name: "x" });             // suffix f6f6 matches the provisional default name
    assert.equal(s.list().length, 3);
    assert.ok(s.get("00000000f6f6").transports.ble);
    s.observe({ transport: "ble", id: B, bleName: "Custom", online: null });     // the id arrives with the name
    assert.equal(s.list().length, 3);
    assert.equal(s.get(B).transports.ble.data.name, "Custom");
});

test("a later Bluetooth sighting of a board with a known default name attaches to it", () => {
    const { s } = store();
    s.observe({ transport: "mqtt", id: "00000000a1b2", name: "Lab" });
    s.observe({ transport: "ble", bleName: "ESPBlocks-A1B2", online: null });
    assert.equal(s.list().length, 1);
    assert.ok(s.get("00000000a1b2").transports.ble);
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

test("USB: a port learned once is online while plugged in, away when unplugged", () => {
    const { s } = store();
    s.observe({ transport: "usb", id: A, data: { portKey: "1a86:7523#0" } });
    s.learnUsbPort("1a86:7523#0", A);
    s.usbPresent([]);
    assert.equal(s.get(A).transports.usb.online, false);
    s.usbPresent(["1a86:7523#0"]);
    assert.equal(s.get(A).transports.usb.online, true);
    assert.deepEqual(usbPortKeys([{ getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }) }, { getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }) }, {}]),
        ["1a86:7523#0", "1a86:7523#1", "0:0#0"]);
    assert.equal(ago(0, 10), "never");
    assert.equal(ago(1000, 1000 + 5 * 60000), "5 min ago");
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

test("multi-upload: a failed device is tried once more over its next transport; Bluetooth waits for the user's click", async () => {
    const s = listOf([["000000000001", "mqtt", "ble"]]);
    const mqtt = fakePlugin("mqtt", () => ({ openError: "broker down" })), ble = fakePlugin("ble");
    const clicks = [];
    const d = deps({ mqtt, ble }, { gesture: async (job, t) => { clicks.push([job.name, t]); } });
    const [r] = await runUploads(buildJobs(s, ["000000000001"]), d);
    assert.equal(r.status, "done");
    assert.equal(r.retried, true);
    assert.equal(r.transport, "ble");
    assert.deepEqual(clicks, [["Dev 01", "ble"]], "only the Bluetooth attempt needs a click");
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
