// serial-bridge.ts - the editor's end of the radio stick's serial protocol (docs/espnow-bridge-protocol.md,
// board side runtime/espbits/_bridge.py): frames 0xE5 0xB1 | length | type | payload | CRC-32, and a small request /
// reply client on top of a Transport (a Web Serial port).

import { crc32 } from "../webserial/zip";
import { Transport } from "../webserial/transport";
import { BleError } from "../upload/protocol-link";

export const MAGIC = [0xE5, 0xB1];
const MAX_PAYLOAD = 300;
/** Listening time per channel of a normal scan (ms). */
export const SCAN_DWELL_MS = 40;
/** Listening time of the second scan that runs when the first one heard nothing: it also finds a board that answers slowly (ms). */
export const SLOW_SCAN_DWELL_MS = 100;
/** The write to the stick failed: the USB device went away. */
const STICK_LOST = "The radio stick was unplugged or stopped answering. Plug it in again and try again.";
const HELLO_TRIES = 3;                    // HELLO writes before the port is declared "not a radio stick"
const HELLO_TRY_MS = 2000;                // wait for the answer to one HELLO

/** Request types; replies are the request + 0x80. */
export const B = { HELLO: 1, SCAN: 2, OPEN: 3, TX: 4, CLOSE: 5, SETCHAN: 6, EXIT: 7, RX: 0xA0, BEACON: 0xA1, ERROR: 0xFF } as const;
export const SCAN_DONE = B.SCAN + 0x80;

/** One serial frame. */
export function encodeBridgeFrame(type: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
    const body = new Uint8Array(1 + payload.length);
    body[0] = type;
    body.set(payload, 1);
    const out = new Uint8Array(4 + body.length + 4);
    out.set(MAGIC, 0);
    out[2] = body.length & 255;
    out[3] = body.length >> 8;
    out.set(body, 4);
    new DataView(out.buffer).setUint32(4 + body.length, crc32(body), true);
    return out;
}

/** Re-assembles frames from a byte stream, skipping garbage and frames with a wrong CRC. */
export class BridgeParser {
    private buf: number[] = [];
    bad = 0;

    push(data: Uint8Array): { type: number; payload: Uint8Array }[] {
        for (const b of data) this.buf.push(b);
        const out: { type: number; payload: Uint8Array }[] = [];
        for (;;) {
            let i = -1;
            for (let k = 0; k + 1 < this.buf.length; k++) if (this.buf[k] === MAGIC[0] && this.buf[k + 1] === MAGIC[1]) { i = k; break; }
            if (i < 0) { this.buf = this.buf.slice(-1); return out; }
            this.buf = this.buf.slice(i);
            if (this.buf.length < 4) return out;
            const n = this.buf[2] | (this.buf[3] << 8);
            if (n < 1 || n > MAX_PAYLOAD + 1) { this.bad++; this.buf = this.buf.slice(2); continue; }
            if (this.buf.length < 4 + n + 4) return out;
            const body = Uint8Array.from(this.buf.slice(4, 4 + n));
            const crc = (this.buf[4 + n] | (this.buf[5 + n] << 8) | (this.buf[6 + n] << 16) | (this.buf[7 + n] << 24)) >>> 0;
            if (crc !== crc32(body)) { this.bad++; this.buf = this.buf.slice(2); continue; }
            this.buf = this.buf.slice(8 + n);
            out.push({ type: body[0], payload: body.slice(1) });
        }
    }
}

/** A beacon heard during a scan (the tag is not verified here: only the editor knows the access code). */
export interface BeaconHit {
    mac: string;
    rssi: number;
    channel: number;
    /** Beacon body and its 16 byte tag. */
    body: Uint8Array;
    tag: Uint8Array;
}

/** What the stick says about itself. */
export interface StickInfo {
    role: number;
    proto: number;
    channel: number;
    mac: string;
    version: string;
}

/** Hex of bytes. */
export function macHex(b: Uint8Array): string {
    return Array.from(b).map(x => x.toString(16).padStart(2, "0")).join("");
}

/** Bytes of a 12 digit hex MAC. */
export function macBytes(h: string): Uint8Array {
    return Uint8Array.from(h.match(/../g)!.map(x => parseInt(x, 16)));
}

/** Client of one radio stick. Requests are serialised (the stick handles one at a time). */
export class SerialBridge {
    private parser = new BridgeParser();
    private waiter: { type: number; resolve: (p: Uint8Array) => void; reject: (e: Error) => void } | null = null;
    private beacons: BeaconHit[] = [];
    private chain: Promise<unknown> = Promise.resolve();
    /** Called for every secure message the stick relays from the opened board. */
    onRx: ((mac: string, rssi: number, data: Uint8Array) => void) | null = null;
    /** Called when the stick's USB device went away while the port was in use (set by the pipe of the running link). */
    onLost: (() => void) | null = null;

    constructor(private transport: Transport, private timeoutMs = 3000) {
        transport.setDataHandler(d => this.onData(d));
    }

    private onData(data: Uint8Array): void {
        for (const f of this.parser.push(data)) {
            if (f.type === B.RX) {
                this.onRx?.(macHex(f.payload.slice(0, 6)), new Int8Array(f.payload.buffer, f.payload.byteOffset + 6, 1)[0], f.payload.slice(7));
            } else if (f.type === B.BEACON) {
                const body = f.payload.slice(8);
                this.beacons.push({ mac: macHex(f.payload.slice(0, 6)), rssi: new Int8Array(f.payload.buffer, f.payload.byteOffset + 6, 1)[0], channel: f.payload[7],
                    body: body.slice(0, -16), tag: body.slice(-16) });
            } else if (this.waiter && (f.type === this.waiter.type || f.type === B.ERROR)) {
                const w = this.waiter;
                this.waiter = null;
                if (f.type === B.ERROR) w.reject(new BleError(`The radio stick refused the request (code ${f.payload[0]}).`));
                else w.resolve(f.payload);
            }
        }
    }

    /** Sends a request and waits for its reply; one request at a time. */
    private request(type: number, payload: Uint8Array, timeoutMs = this.timeoutMs): Promise<Uint8Array> {
        const run = () => new Promise<Uint8Array>((resolve, reject) => {
            const t = setTimeout(() => { this.waiter = null; reject(new BleError("The radio stick did not answer.")); }, timeoutMs);
            this.waiter = { type: type + 0x80, resolve: p => { clearTimeout(t); resolve(p); }, reject: e => { clearTimeout(t); reject(e); } };
            this.transport.write(encodeBridgeFrame(type, payload)).catch(() => { clearTimeout(t); this.waiter = null; reject(new BleError(STICK_LOST)); });
        });
        const next = this.chain.then(run, run);
        this.chain = next.catch(() => { });
        return next;
    }

    /**
     * HELLO: proves the port is a radio stick and reports its MAC and channel.
     *
     * Opening the port can reset the stick (the USB serial chip pulses EN), and a stick needs 3.0 to 3.7 s after a reset
     * before it reads requests (measured on the iot:bit, MicroPython v1.29.0). A request written during that time is lost,
     * so an unanswered HELLO is repeated: the writes happen at 0, 2 and 4 s, i.e. one of them arrives after the boot.
     */
    async hello(): Promise<StickInfo> {
        let p: Uint8Array | null = null;
        for (let i = 0; !p; i++) {
            try {
                p = await this.request(B.HELLO, new Uint8Array(0), HELLO_TRY_MS);
            } catch (e) {
                // only an unanswered request is repeated; a refusal of the stick is final
                if (i + 1 >= HELLO_TRIES || !/did not answer/.test(String((e as Error).message))) throw e;
            }
        }
        return { role: p[0], proto: p[1], channel: p[2], mac: macHex(p.slice(3, 9)), version: new TextDecoder().decode(p.slice(9)) };
    }

    /** Sweeps all channels `sweeps` times and returns every beacon heard (duplicates included). */
    async scan(sweeps = 3, dwellMs = SCAN_DWELL_MS): Promise<BeaconHit[]> {
        this.beacons = [];
        await this.request(B.SCAN, new Uint8Array([sweeps, dwellMs]), sweeps * 13 * (dwellMs + 10) + 3000);
        const hits = this.beacons;
        this.beacons = [];
        return hits;
    }

    /** Locks the stick on the board's channel and makes it a peer. */
    async open(mac: string, channel: number): Promise<void> {
        const p = new Uint8Array(7);
        p.set(macBytes(mac), 0);
        p[6] = channel;
        await this.request(B.OPEN, p);
    }

    /** Sends one secure message to the board. Resolves with whether the board acknowledged it (the stick already retried). */
    async tx(mac: string, data: Uint8Array): Promise<boolean> {
        const p = new Uint8Array(6 + data.length);
        p.set(macBytes(mac), 0);
        p.set(data, 6);
        const r = await this.request(B.TX, p);
        return r[6] === 1;
    }

    /** Forgets the board on the stick. */
    async close(mac: string): Promise<void> {
        await this.request(B.CLOSE, macBytes(mac));
    }

    /** Leaves the stick role (the board returns to its REPL). */
    async exit(): Promise<void> {
        await this.request(B.EXIT, new Uint8Array(0));
    }

    /** Stops listening to the port. */
    detach(): void {
        this.transport.setDataHandler(null);
    }
}
