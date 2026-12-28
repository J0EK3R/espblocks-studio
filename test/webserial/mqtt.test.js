// mqtt.test.js - the MQTT upload end to end without a browser: the editor's own MQTT-over-WebSocket client, plugin and
// secure channel against test/helpers/mini-broker.js and the REAL board code (test/webserial/mqtt_sim.py), with faults
// injected at the broker. Message numbers count the board-bound messages of one connection (20 is a DATA frame of the first window).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { MqttSim, PROFILE } = require("./mqtt_sim");
const { MqttWs, brokerUrlProblem } = require("../../built/editor/mqtt/mqtt-ws");
const { mqttPlugin, scanPresence } = require("../../built/editor/mqtt/mqtt-plugin");
const { MqttSettingsStore, validTopicPart } = require("../../built/editor/mqtt/settings");
const { ProfileStore } = require("../../built/editor/secure/profile");
const { LinkFileStore } = require("../../built/editor/upload/linkstore");
const { Uploader, MAIN_PY, programHeader } = require("../../built/editor/webserial/uploader");
const { buildBundle } = require("../../scripts/build-runtime-bundle");

const MAC_A = "a1b2c3d4e5f6", MAC_B = "a1b2c3d4e5f7";
const BASE_A = "espblocks/1a2b3c4d/" + MAC_A;
const sims = [];
test.after(async () => { for (const s of sims) await s.dispose(); });

function memoryStorage(init = {}) {
    const data = new Map(Object.entries(init));
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
}

/** Broker + boards + a plugin host wired to them. */
async function rig(targets, opts = {}) {
    const sim = await MqttSim.start(targets, opts.broker);
    sims.push(sim);
    const profile = new ProfileStore(memoryStorage({ "espblocks.profile": JSON.stringify(opts.profile || PROFILE) }));
    const settings = new MqttSettingsStore(memoryStorage());
    settings.set({ url: sim.url, boardHost: "127.0.0.1", boardPort: sim.broker.tcpPort, user: opts.user || "", password: opts.pass || "", root: "espblocks", channel: "1a2b3c4d" });
    const host = { profile, settings, pageProtocol: () => "http:", discoverMs: 600, restartMs: 20000,
        linkOptions: { handshakeMs: 800, handshakeTries: 6, timeoutMs: 8000, ackWaitMs: 3000, ...opts.link } };
    const ui = { log: () => { }, status: () => { }, pickTarget: async () => null, askPin: async () => null };
    const env = { board: "iotbit", boardTitle: "iot:bit", nav: {}, storage: null, profile };
    return { sim, profile, settings, host, ui, env, plugin: mqttPlugin(host), flash: sim.specs[0].flash };
}

async function discoverOne(r) {
    const found = await r.plugin.discover(r.env, r.ui);
    assert.ok(found.entries.length >= 1, "no board found " + (found.note || ""));
    return found;
}

test("settings and broker address checks", () => {
    assert.equal(brokerUrlProblem("wss://broker.hivemq.com:8884/mqtt", "https:"), "");
    assert.match(brokerUrlProblem("ws://example.org:9001", "https:"), /only allows wss/);
    assert.equal(brokerUrlProblem("ws://localhost:9001", "https:"), "");
    assert.match(brokerUrlProblem("mqtt://x", "http:"), /wss:\/\//);
    assert.match(brokerUrlProblem("nonsense", "http:"), /not a valid URL/);
    assert.ok(validTopicPart("espblocks") && !validTopicPart("a/b") && !validTopicPart("a#") && !validTopicPart(""));
    const s = new MqttSettingsStore(memoryStorage());
    assert.equal(s.get(), null);
    assert.throws(() => s.set({ url: "wss://x", boardHost: "x", boardPort: 1883, user: "", password: "", root: "a/b", channel: "c" }), /Topic root/);
});

test("MQTT client: CONNECT with user / password, retained messages, wildcards, will, split and merged packets", async () => {
    const sim = await MqttSim.start([], { broker: undefined });
    sims.push(sim);
    sim.broker.users = { u: "p" };
    const bad = new MqttWs(sim.url, { clientId: "x", user: "u", password: "wrong" });
    await assert.rejects(bad.connect(), /user name \/ password/);
    const a = new MqttWs(sim.url, { clientId: "a", user: "u", password: "p" });
    a.setWill("t/a/will", "gone", true);
    await a.connect();
    a.publish("t/a/hello", "hi", true);
    const b = new MqttWs(sim.url, { clientId: "b", user: "u", password: "p" });
    const got = [];
    b.onMessage = (t, p, retained) => got.push([t, new TextDecoder().decode(p), retained]);
    await b.connect();
    await b.subscribe("t/+/hello");
    await new Promise(r => setTimeout(r, 100));
    assert.deepEqual(got, [["t/a/hello", "hi", true]]);
    a.publish("t/a/hello", "again");
    a.publish("t/x/other", "no");
    await new Promise(r => setTimeout(r, 100));
    assert.deepEqual(got.at(-1), ["t/a/hello", "again", false]);
    assert.equal(got.length, 2);
    await b.subscribe("t/a/will");
    sim.broker.kick();                                        // a dies: its retained will is published (b is cut too, check the store)
    await new Promise(r => setTimeout(r, 100));
    assert.equal(sim.broker.retained.get("t/a/will").toString(), "gone");
    b.close();
});

test("MQTT client: a refused subscription (SUBACK 0x80) is an error", async () => {
    const sim = await MqttSim.start([]);
    sims.push(sim);
    sim.broker.denySubscribe = f => f.startsWith("secret/");
    const a = new MqttWs(sim.url, { clientId: "a" });
    await a.connect();
    await a.subscribe("public/#");
    await assert.rejects(a.subscribe("secret/#"), /refused the subscription to secret/);
    a.close();
});

test("presence: verified online boards are listed, foreign access code and offline are counted, LWT turns a board offline", { timeout: 60000 }, async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3" }, { mac: MAC_B, name: "Other", key: "11".repeat(32) }]);
    await r.sim.waitPresence(BASE_A, true);
    await r.sim.waitPresence("espblocks/1a2b3c4d/" + MAC_B, true);
    let found = await r.plugin.discover(r.env, r.ui);
    assert.deepEqual(found.entries.map(e => [e.id, e.label]), [[MAC_A, "Desk 3"]]);
    assert.match(found.note, /1 board\(s\) with another access code/);
    r.sim.power(MAC_A, false);
    await r.sim.waitPresence(BASE_A, false);
    found = await r.plugin.discover(r.env, r.ui);
    assert.deepEqual(found.entries, []);
    assert.match(found.note, /1 board\(s\) offline/);
    r.sim.power(MAC_A, true);
    await r.sim.waitPresence(BASE_A, true);
    assert.equal((await r.plugin.discover(r.env, r.ui)).entries.length, 1);
});

test("full upload over the broker: runtime + program arrive intact, the board restarts and the console reconnects", { timeout: 120000 }, async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3" }]);
    await r.sim.waitPresence(BASE_A, true);
    const target = (await discoverOne(r)).entries[0];
    const conn = await r.plugin.open(r.env, target, r.ui);
    assert.equal(r.settings.last(), MAC_A);
    const bundle = buildBundle();
    const logs = [];
    await new Uploader(conn.store, "", m => logs.push(m)).upload("basic.show_string('hi')\n", "iotbit", bundle);
    for (const rel of Object.keys(bundle.files)) assert.equal(fs.readFileSync(path.join(r.flash, "lib/espbits", rel), "utf8"), bundle.files[rel], rel);
    assert.equal(fs.readFileSync(path.join(r.flash, "program.py"), "utf8"), programHeader("iotbit") + "basic.show_string('hi')\n");
    assert.equal(fs.readFileSync(path.join(r.flash, "main.py"), "utf8"), MAIN_PY);
    assert.ok(!fs.readdirSync(path.join(r.flash, "lib/espbits")).some(n => n.endsWith(".part")));
    await conn.afterUpload();                                  // reconnect + HELLO after the board restarted
    assert.ok(conn.alive());
    const logs2 = [];
    await new Uploader(conn.store, "", m => logs2.push(m)).upload("pass\n", "iotbit", bundle);
    assert.ok(logs2.includes("runtime is up to date"), logs2.join("|"));
    await conn.close();
});

test("lost, duplicated and corrupted messages at the broker are repaired by the transfer protocol", { timeout: 180000 }, async () => {
    for (const fault of ["lose", "duplicate", "corrupt"]) {
        const r = await rig([{ mac: MAC_A, name: "Desk 3" }]);
        await r.sim.waitPresence(BASE_A, true);
        const target = (await discoverOne(r)).entries[0];
        let n = 0;
        r.sim.broker.filter = (topic, payload) => {
            if (!topic.endsWith("/req") || ++n !== 20) return [payload];
            if (fault === "lose") return [];
            if (fault === "duplicate") return [payload, payload];
            const bad = Buffer.from(payload); bad[bad.length - 1] ^= 0x55; return [bad];
        };
        const conn = await r.plugin.open(r.env, target, r.ui);
        const retries = [];
        conn.store.onProgress = m => retries.push(m);
        const big = "x = 1\n".repeat(3000);
        await new Uploader(conn.store, "", () => { }).upload(big, "iotbit", { version: "v", files: {} });
        assert.equal(fs.readFileSync(path.join(r.flash, "program.py"), "utf8"), programHeader("iotbit") + big, fault);
        assert.ok(!fs.existsSync(path.join(r.flash, "program.py.part")), fault);
        await conn.close();
    }
});

test("a recorded session replayed later is ignored; a wrong access code gets a clear message", { timeout: 60000 }, async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3" }]);
    await r.sim.waitPresence(BASE_A, true);
    const target = (await discoverOne(r)).entries[0];
    const conn = await r.plugin.open(r.env, target, r.ui);
    await conn.store.begin();
    await conn.close();
    const recorded = r.sim.broker.log.filter(l => l.topic === BASE_A + "/req").map(l => l.payload);
    assert.ok(recorded.length >= 2);
    const answers = () => r.sim.broker.log.filter(l => l.topic === BASE_A + "/res").map(l => Buffer.from(l.payload).toString("hex"));
    const before = answers();
    const replay = new MqttWs(r.sim.url, { clientId: "attacker" });
    await replay.connect();
    for (const m of recorded.slice(1)) replay.publish(BASE_A + "/req", m);   // every DATA envelope of the old session
    await new Promise(res => setTimeout(res, 600));
    replay.close();
    // The session is still open on the board (the editor sends no BYE over MQTT), so a repeated request may be answered from the
    // repeat cache: with the byte-identical answer the first run produced, never with something new and without running again.
    const seen = new Set(before);
    for (const a of answers()) assert.ok(seen.has(a), "the board answered a replayed message with something new");
    // another access code: the board is not even listed, and opening it directly gets no answer
    const other = new ProfileStore(memoryStorage({ "espblocks.profile": JSON.stringify({ salt: PROFILE.salt, code: "WRONGCODEWRONGCO" }) }));
    const plugin2 = mqttPlugin({ ...r.host, profile: other, linkOptions: { handshakeMs: 300, handshakeTries: 2 } });
    const found = await plugin2.discover(r.env, r.ui);
    assert.equal(found.entries.length, 0);
    await assert.rejects(plugin2.open(r.env, target, r.ui), /did not answer.*(offline|access code)/);
});

test("a second editor gets BUSY", { timeout: 60000 }, async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3" }]);
    await r.sim.waitPresence(BASE_A, true);
    const target = (await discoverOne(r)).entries[0];
    const first = await r.plugin.open(r.env, target, r.ui);
    await first.link.sayHello();
    await assert.rejects(r.plugin.open(r.env, target, r.ui), /in use by another editor/);
    await first.close();
});

test("broker restart in the middle of an upload: the transfer fails cleanly, no .part stays, the board reconnects and the next upload works", { timeout: 120000 }, async () => {
    const r = await rig([{ mac: MAC_A, name: "Desk 3" }]);
    await r.sim.waitPresence(BASE_A, true);
    const target = (await discoverOne(r)).entries[0];
    const conn = await r.plugin.open(r.env, target, r.ui);
    let n = 0;
    r.sim.broker.filter = (topic, payload) => { if (topic.endsWith("/req") && ++n === 14) setTimeout(() => r.sim.broker.kick(), 0); return [payload]; };
    const big = "z = 3\n".repeat(4000);
    await assert.rejects(new Uploader(conn.store, "", () => { }).upload(big, "iotbit", { version: "v", files: {} }));
    r.sim.broker.filter = null;
    await conn.close();
    await new Promise(res => setTimeout(res, 7000));          // back-off of the board (5 s)
    await r.sim.waitPresence(BASE_A, true);
    assert.ok(!fs.existsSync(path.join(r.flash, "program.py.part")));
    const conn2 = await r.plugin.open(r.env, (await discoverOne(r)).entries[0], r.ui);
    await new Uploader(conn2.store, "", () => { }).upload("pass\n", "iotbit", { version: "v", files: {} });
    assert.match(fs.readFileSync(path.join(r.flash, "program.py"), "utf8"), /pass/);
    await conn2.close();
});

test("plugin availability: board, access code, broker and page protocol decide ready / needs setup / unavailable", async () => {
    const profile = new ProfileStore(memoryStorage());
    const settings = new MqttSettingsStore(memoryStorage());
    const host = { profile, settings, pageProtocol: () => "https:", makeSocket: () => null };
    const plugin = mqttPlugin(host);
    const env = b => ({ board: b, boardTitle: b, nav: {}, storage: null, profile });
    assert.equal(plugin.availability(env("webbitv2")).state, "needs-setup");           // Web-bit V2 supports MQTT
    assert.equal(plugin.availability(env("foxbit")).state, "needs-setup");              // Fox:bit (classic ESP32) supports MQTT too
    assert.equal(plugin.availability(env("nonsense")).state, "unavailable");
    profile.generate();
    assert.match(plugin.availability(env("iotbit")).reason, /No broker/);
    settings.set({ url: "ws://example.org:9001", boardHost: "x", boardPort: 1883, user: "", password: "", root: "espblocks", channel: "1a2b3c4d" });
    assert.equal(plugin.availability(env("iotbit")).state, "unavailable");              // ws:// on an https page
    settings.set({ url: "wss://example.org:8884/mqtt", boardHost: "x", boardPort: 1883, user: "", password: "", root: "espblocks", channel: "1a2b3c4d" });
    assert.equal(plugin.availability(env("iotbit")).state, "ready");
});
