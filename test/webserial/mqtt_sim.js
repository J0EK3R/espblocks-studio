// mqtt_sim.js - test helper: starts test/helpers/mini-broker.js and test/webserial/mqtt_sim.py (the REAL board code of the
// MQTT upload on a fake flash, talking plain TCP to the broker). The editor side connects over WebSocket.
"use strict";
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { MiniBroker } = require("../helpers/mini-broker");
const { deriveMaster, hex } = require("../../built/editor/secure/crypto");

const ROOT = path.resolve(__dirname, "../..");
/** The access code profile used by the tests. */
const PROFILE = { salt: "000102030405060708090a0b0c0d0e0f", code: "ABCDEFGHJKLMNPQR" };
let masterCache = null;
async function master() {
    if (!masterCache) masterCache = await deriveMaster(PROFILE.code, PROFILE.salt);
    return masterCache;
}
const tmpFlash = () => fs.mkdtempSync(path.join(os.tmpdir(), "mqtt-"));

/** Broker + board simulation. targets: [{ mac, name, flash?, key?, board?, channel?, root?, user?, pass? }]. */
class MqttSim {
    static async start(targets, brokerOpts = {}, external = null) {
        const broker = external ? { tcpPort: external.port, wsPort: 0, stop: async () => { } } : await new MiniBroker(brokerOpts).start();
        const m = hex(await master());
        const specs = targets.map(t => ({ board: "iotbit", channel: "1a2b3c4d", root: "espblocks", key: m, flash: tmpFlash(), ...t }));
        const sim = new MqttSim(broker, specs);
        sim.proc = spawn("python3", ["-I", path.join(__dirname, "mqtt_sim.py"), ROOT, JSON.stringify({ port: broker.tcpPort, host: external ? external.host : "127.0.0.1", targets: specs })]);
        sim.proc.stderr.on("data", d => process.stderr.write("[mqtt_sim] " + d));
        sim.proc.stdout.on("data", () => { });
        return sim;
    }
    constructor(broker, specs) { this.broker = broker; this.specs = specs; this.proc = null; }
    /** ws:// address of the broker for the editor. */
    get url() { return `ws://127.0.0.1:${this.broker.wsPort}/mqtt`; }
    /** Powers a board off (cut TCP connection, the will goes out) or on. */
    power(mac, on) { this.proc.stdin.write(`${on ? "on" : "kill"} ${mac}\n`); }
    /** Waits until the broker holds a retained presence of the board with online = true/false. */
    async waitPresence(topicBase, online, ms = 20000) {
        const end = Date.now() + ms;
        while (Date.now() < end) {
            const p = this.broker.retained.get(topicBase + "/hello");
            if (p) { try { if (JSON.parse(p.toString()).online === online) return; } catch (e) { /* not JSON */ } }
            await new Promise(r => setTimeout(r, 50));
        }
        throw new Error(`no ${online ? "online" : "offline"} presence on ${topicBase}`);
    }
    async dispose() {
        try { this.proc.kill(); } catch (e) { /* gone */ }
        await this.broker.stop();
    }
}

module.exports = { MqttSim, PROFILE, master, tmpFlash };
