// mqtt-live.test.js - OPT-IN live test against a public broker (never part of `npm test`).
//
//   ESPB_LIVE_WSS=wss://broker.hivemq.com:8884/mqtt ESPB_LIVE_TCP=broker.hivemq.com:1883 npm run test:live-mqtt
//
// The REAL board code (_wifiup + _umqtt over a TCP socket) runs in test/webserial/mqtt_sim.py on a temporary flash; this
// test connects over wss with the editor's client, lists the board by its authenticated presence and uploads a program.
// A random channel name keeps other users of the public broker out of the way. Needs `npm run build` first.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { MqttSim, PROFILE, tmpFlash } = require("../webserial/mqtt_sim");
const { mqttPlugin } = require("../../built/editor/mqtt/mqtt-plugin");
const { MqttSettingsStore } = require("../../built/editor/mqtt/settings");
const { ProfileStore } = require("../../built/editor/secure/profile");
const { Uploader, programHeader } = require("../../built/editor/webserial/uploader");

const WSS = process.env.ESPB_LIVE_WSS;
const TCP = process.env.ESPB_LIVE_TCP;

function memoryStorage(init = {}) {
    const data = new Map(Object.entries(init));
    return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
}

test("live: presence and upload through a public broker", { skip: !WSS || !TCP, timeout: 180000 }, async () => {
    const [host, port] = TCP.split(":");
    const channel = crypto.randomBytes(4).toString("hex");
    const flash = tmpFlash();
    const sim = await MqttSim.start([{ mac: "a1b2c3d4e5f6", name: "Live 1", flash, channel }], {}, { host, port: Number(port) });
    try {
        const profile = new ProfileStore(memoryStorage({ "espblocks.profile": JSON.stringify(PROFILE) }));
        const settings = new MqttSettingsStore(memoryStorage());
        settings.set({ url: WSS, boardHost: host, boardPort: Number(port), user: "", password: "", root: "espblocks", channel });
        const plugin = mqttPlugin({ profile, settings, pageProtocol: () => "https:", discoverMs: 4000, linkOptions: { handshakeMs: 3000, timeoutMs: 15000 } });
        const env = { board: "iotbit", boardTitle: "iot:bit", nav: {}, storage: null, profile };
        const ui = { log: m => console.log("  " + m), status: () => { }, pickTarget: async () => null, askPin: async () => null };
        let entries = [];
        for (let i = 0; i < 10 && !entries.length; i++) entries = (await plugin.discover(env, ui)).entries;     // the board needs a few seconds to join
        assert.equal(entries.length, 1, "the board did not show up on the broker");
        const conn = await plugin.open(env, entries[0], ui);
        await new Uploader(conn.store, "", m => console.log("  " + m)).upload("pass\n", "iotbit", { version: "live", files: {} });
        assert.equal(fs.readFileSync(path.join(flash, "program.py"), "utf8"), programHeader("iotbit") + "pass\n");
        await conn.close();
    } finally { await sim.dispose(); }
});
