// enow_sim.js - test helper: a fake Web Serial port wired to test/webserial/enow_sim.py (the REAL radio stick code of
// runtime/espbits/_bridge.py plus simulated target boards running the real ESP-NOW transport, secure channel and protocol
// session on a fake air). EnowSim.serial() is a navigator.serial look-alike for the editor's StickManager.
"use strict";
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { deriveMaster, hex } = require("../../built/editor/secure/crypto");

const ROOT = path.resolve(__dirname, "../..");
const SIM = path.join(__dirname, "enow_sim.py");

/** The access code profile used by the tests and its master key. */
const PROFILE = { salt: "000102030405060708090a0b0c0d0e0f", code: "ABCDEFGHJKLMNPQR" };
let masterCache = null;
async function master() {
    if (!masterCache) masterCache = await deriveMaster(PROFILE.code, PROFILE.salt);
    return masterCache;
}

/** A fresh temporary directory (the "flash" of a simulated board). */
function tmpFlash() {
    return fs.mkdtempSync(path.join(os.tmpdir(), "espnow-"));
}

/**
 * Starts the simulation. `targets`: [{ mac, name, channel, flash, board, key? }] (key defaults to the profile's master);
 * faults: { lose, duplicate, corrupt } = 1-based numbers of the secure messages to the targets.
 */
class EnowSim {
    constructor(proc) {
        this.proc = proc;
        this.port = null;
        this.written = 0;
        this.dead = false;
    }

    static async start(targets, faults = {}) {
        const m = hex(await master());
        const config = { targets: targets.map(t => ({ board: "iotbit", channel: 6, key: m, ...t })), ...faults };
        const proc = spawn("python3", ["-I", SIM, ROOT, JSON.stringify(config)]);
        const sim = new EnowSim(proc);
        sim.config = config.targets;
        proc.stderr.on("data", d => process.stderr.write("[enow_sim] " + d));
        proc.on("exit", () => { sim.dead = true; });
        return sim;
    }

    /** navigator.serial look-alike: one port (the stick), always the same object. */
    serial() {
        const sim = this;
        let controller;
        const port = {
            readable: null, writable: null,
            getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }),
            open() {
                if (sim.unplugged) return Promise.reject(new DOMException("The device has been lost.", "NetworkError"));
                this.readable = new ReadableStream({ start(c) { controller = c; } });
                this.writable = new WritableStream({ write(chunk) { if (sim.unplugged) throw new DOMException("The device has been lost.", "NetworkError"); sim.written += chunk.length; return new Promise(res => sim.proc.stdin.write(Buffer.from(chunk), res)); } });
                return Promise.resolve();
            },
            close() { return Promise.resolve(); },
            setSignals() { return Promise.resolve(); }
        };
        this.proc.stdout.on("data", d => { try { controller && controller.enqueue(new Uint8Array(d)); } catch (e) { /* port closed */ } });
        this.port = port;
        Object.defineProperty(this, "controller", { get: () => controller });
        return { getPorts: async () => [port], requestPort: async () => port };
    }

    /** The stick's USB cable is pulled: reads fail, writes fail, open() fails until replug(). */
    unplug() {
        this.unplugged = true;
        try { this.controller.error(new DOMException("The device has been lost.", "NetworkError")); } catch (e) { /* already closed */ }
    }

    replug() {
        this.unplugged = false;
    }

    dispose() {
        try { this.proc.kill(); } catch (e) { /* gone */ }
    }
}

module.exports = { EnowSim, PROFILE, master, tmpFlash };
