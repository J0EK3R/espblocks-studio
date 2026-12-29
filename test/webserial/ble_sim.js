// ble_sim.js - test helper: a fake Web Bluetooth device backed by the real Python board session.
//
// SimBoard spawns test/webserial/ble_board_sim.py on a temp directory (the "flash"). fakeBluetooth()
// returns a navigator.bluetooth look-alike for BleLink; the board "resets" (process exit) after FINISH
// and is restarted with the same flash on the next gatt.connect(). Faults can be injected on writes.
// A write settles only when the board answered it (after its handler returned) or fails when the board died first, as on a
// real Bluetooth stack. opts.legacyReset starts boards that reset inside the write handler (runtimes before 0.13.1).
"use strict";
const { spawn } = require("child_process");
const path = require("path");
const crypto = require("crypto");

const RUNTIME = path.resolve(__dirname, "../../runtime");
const SIM = path.join(__dirname, "ble_board_sim.py");

/** PIN key as the editor derives it: sha256(salt + pin). */
function pinHash(salt, pin) { return crypto.createHash("sha256").update(salt + pin).digest("hex"); }

/** One running board process. */
class SimBoard {
    constructor(flash, { salt = "0a0b", pin = "123456", board = "iotbit", mtu = 185, legacyReset = false } = {}) {
        this.flash = flash;
        this.proc = spawn("python3", ["-I", SIM, RUNTIME, flash, pinHash(salt, pin), salt, board], { env: { ...process.env, SIM_MTU: String(mtu), ...(legacyReset ? { SIM_LEGACY_RESET: "1" } : {}) } });
        this.hooks = [];
        this.exited = false;
        this.onData = null;
        this.onExit = null;
        this.proc.stdout.on("data", d => this.onData && this.onData(new Uint8Array(d)));
        this.pending = [];                  // writes the board has not answered yet (resolve / reject), oldest first
        this.proc.stderr.on("data", d => {
            for (const line of String(d).split("\n")) {
                if (line.startsWith("HOOK ")) this.hooks.push(line.slice(5));
                else if (line === "ACK") { const w = this.pending.shift(); if (w) w.resolve(); }
                else if (line.trim()) process.stderr.write("[sim] " + line + "\n");
            }
        });
        this.proc.stdin.on("error", () => { /* the board was killed while a write was in flight */ });
        this.proc.on("exit", () => {
            this.exited = true;
            // like a real stack: a write that was not answered before the link dropped fails (Web Bluetooth: NetworkError)
            for (const w of this.pending.splice(0)) w.reject(Object.assign(new Error("GATT Server is disconnected. Cannot perform GATT operations."), { name: "NetworkError" }));
            if (this.onExit) this.onExit();
        });
    }
    /** Writes to the RX characteristic; the promise settles like writeValueWithResponse: when the board answered, or rejects when it died first. */
    write(bytes) {
        return new Promise((resolve, reject) => {
            if (this.exited || this.proc.stdin.destroyed) return reject(Object.assign(new Error("GATT Server is disconnected."), { name: "NetworkError" }));
            this.pending.push({ resolve, reject });
            const head = Buffer.alloc(2);
            head.writeUInt16LE(bytes.length);                      // one length prefixed record per write: the board answers every record
            this.proc.stdin.write(Buffer.concat([head, Buffer.from(bytes)]), () => { });
        });
    }
    kill() { try { this.proc.kill(); } catch (e) { /* gone */ } }
}

/**
 * Fake navigator.bluetooth. opts: salt, pin, board, mtu, connectFails (+ connectFailName), notifySize (bytes per notification, default 20),
 * mutateWrite(n, bytes) -> bytes | null | undefined (null = drop the write), notFound (requestDevice rejects).
 * Returns { bluetooth, state } where state.board is the current SimBoard and state.writes counts writes.
 */
function fakeBluetooth(flash, opts = {}) {
    const state = { board: null, writes: 0, connects: 0, listeners: {}, boards: [] };
    const notifySize = opts.notifySize || 20;
    let rxListeners = [];
    const device = {
        name: opts.name || "ESPBlocks-1A2B",
        addEventListener(type, fn) { (state.listeners[type] = state.listeners[type] || []).push(fn); },
        gatt: {
            connected: false,
            async connect() {
                state.connects++;
                if (state.connects <= (opts.connectFails || 0)) throw Object.assign(new Error("GATT Server is disconnected."), opts.connectFailName ? { name: opts.connectFailName } : {});
                rxListeners = [];                       // a new connection has fresh characteristic objects
                if (!state.board || state.board.exited) {
                    state.board = new SimBoard(flash, opts);
                    state.boards.push(state.board);
                    state.board.onData = bytes => {
                        for (let i = 0; i < bytes.length; i += notifySize) {
                            const piece = bytes.slice(i, i + notifySize);
                            const value = new DataView(piece.buffer, piece.byteOffset, piece.byteLength);
                            setImmediate(() => rxListeners.forEach(fn => fn({ target: { value } })));
                        }
                    };
                    state.board.onExit = () => {
                        device.gatt.connected = false;
                        setImmediate(() => (state.listeners.gattserverdisconnected || []).forEach(fn => fn({})));
                    };
                }
                device.gatt.connected = true;
                return device.gatt;
            },
            disconnect() { device.gatt.connected = false; state.disconnects = (state.disconnects || 0) + 1; },
            async getPrimaryService() {
                return {
                    async getCharacteristic(uuid) {
                        if (uuid.endsWith("0001-5b1e-4b6b-9a52-6573706c6f61")) {
                            return {
                                async writeValueWithResponse(data) {
                                    const n = state.writes++;
                                    let bytes = new Uint8Array(data.buffer ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : data);
                                    if (opts.mutateWrite) { const m = opts.mutateWrite(n, bytes); if (m === null) return; if (m) bytes = m; }
                                    await state.board.write(bytes);
                                }
                            };
                        }
                        return {
                            async startNotifications() { },
                            addEventListener(type, fn) { rxListeners.push(fn); }
                        };
                    }
                };
            }
        }
    };
    const bluetooth = {
        async requestDevice(options) {
            state.lastRequest = options;
            if (opts.notFound) { const e = new Error("User cancelled the requestDevice() chooser."); e.name = "NotFoundError"; throw e; }
            return device;
        }
    };
    state.device = device;
    state.dispose = () => state.boards.forEach(b => b.kill());
    return { bluetooth, state };
}

module.exports = { SimBoard, fakeBluetooth, pinHash };
