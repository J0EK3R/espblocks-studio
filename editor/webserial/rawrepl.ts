// rawrepl.ts - client for the MicroPython "raw REPL" protocol.
//
// Raw REPL (Ctrl-A) executes code without echo: send code, finish with Ctrl-D, the board
// answers "OK", then stdout, 0x04, stderr, 0x04 and the prompt ">". We use it for file
// transfer (base64 chunks, verified by size and SHA-256) and for small control snippets.

import { Transport } from "./transport";

const CTRL_A = 0x01; // enter raw REPL
const CTRL_B = 0x02; // leave raw REPL
const CTRL_C = 0x03; // keyboard interrupt
const CTRL_D = 0x04; // execute / soft reset

/** Raised when the board reports a Python error. */
export class RawReplError extends Error {
    constructor(message: string, public stderr: string) {
        super(message);
        this.name = "RawReplError";
    }
}

/** Result of one executed snippet. */
export interface ExecResult {
    stdout: string;
    stderr: string;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Concatenates byte arrays. */
function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
}

/** Index of `needle` in `hay` (byte search) or -1. */
function indexOf(hay: Uint8Array, needle: Uint8Array, from = 0): number {
    outer: for (let i = from; i <= hay.length - needle.length; i++) {
        for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
        return i;
    }
    return -1;
}

/**
 * Raw REPL session on a transport. Call enter() before exec(), leave() when done.
 */
export class RawRepl {
    private buffer = new Uint8Array(0);
    private waiter: (() => void) | null = null;

    constructor(private transport: Transport, private timeoutMs = 5000) { }

    /** Takes over the incoming data stream. */
    private attach(): void {
        this.transport.setDataHandler(d => {
            this.buffer = concat(this.buffer, d);
            if (this.waiter) this.waiter();
        });
    }

    /** Waits until `marker` is in the buffer, consumes up to and including it, returns the bytes before it. */
    private async readUntil(marker: string | Uint8Array, timeoutMs = this.timeoutMs): Promise<Uint8Array> {
        const needle = typeof marker === "string" ? enc.encode(marker) : marker;
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            const i = indexOf(this.buffer, needle);
            if (i >= 0) {
                const before = this.buffer.slice(0, i);
                this.buffer = this.buffer.slice(i + needle.length);
                return before;
            }
            const left = deadline - Date.now();
            if (left <= 0) {
                throw new Error(`timeout waiting for ${JSON.stringify(dec.decode(needle))}; got ${JSON.stringify(dec.decode(this.buffer).slice(-200))}`);
            }
            await new Promise<void>(resolve => {
                const t = setTimeout(() => { this.waiter = null; resolve(); }, Math.min(left, 50));
                this.waiter = () => { clearTimeout(t); this.waiter = null; resolve(); };
            });
        }
    }

    /**
     * Interrupts a running program and switches the board into raw REPL mode. Three Ctrl-C: the third one also ends the
     * radio stick role of a board (docs/espnow-bridge-protocol.md), which only listens for three in a row.
     */
    async enter(): Promise<void> {
        this.attach();
        this.buffer = new Uint8Array(0);
        await this.transport.write(new Uint8Array([0x0D, CTRL_C, CTRL_C, CTRL_C]));
        await new Promise(r => setTimeout(r, 100));
        this.buffer = new Uint8Array(0);            // drop the banner/echo of the interrupt
        await this.transport.write(new Uint8Array([CTRL_A]));
        await this.readUntil("raw REPL; CTRL-B to exit\r\n>");
    }

    /** Runs python `code`; rejects with RawReplError when the board prints a traceback. */
    async exec(code: string): Promise<ExecResult> {
        const data = enc.encode(code);
        for (let i = 0; i < data.length; i += 256) {         // small chunks: the board's input buffer is tiny
            await this.transport.write(data.slice(i, i + 256));
            await new Promise(r => setTimeout(r, 2));
        }
        await this.transport.write(new Uint8Array([CTRL_D]));
        await this.readUntil("OK");
        const stdout = dec.decode(await this.readUntil(new Uint8Array([CTRL_D])));
        const stderr = dec.decode(await this.readUntil(new Uint8Array([CTRL_D])));
        await this.readUntil(">");
        if (stderr) throw new RawReplError(stderr.trim().split("\n").pop() || "python error", stderr);
        return { stdout, stderr };
    }

    /** Leaves raw REPL mode (back to the friendly prompt). */
    async leave(): Promise<void> {
        await this.transport.write(new Uint8Array([CTRL_B]));
        await new Promise(r => setTimeout(r, 50));
    }

    /** Soft reset (runs boot.py/main.py again); only valid in the friendly REPL. */
    async softReset(): Promise<void> {
        await this.transport.write(new Uint8Array([CTRL_D]));
    }

    /** Hands the data stream back (e.g. to the console). */
    detach(): void {
        this.transport.setDataHandler(null);
    }

    /** Writes a file in base64 chunks and verifies size and SHA-256 on the board. */
    async writeFile(path: string, content: Uint8Array, sha256Hex: string): Promise<void> {
        const q = JSON.stringify(path);
        await this.exec(`import binascii, hashlib\nf = open(${q}, 'wb')`);
        for (let i = 0; i < content.length; i += 192) {       // 192 raw bytes = 256 base64 characters
            const b64 = base64(content.slice(i, i + 192));
            await this.exec(`f.write(binascii.a2b_base64('${b64}'))`);
        }
        await this.exec("f.close()");
        const check = await this.exec(
            `h = hashlib.sha256()\nf = open(${q}, 'rb')\n` +
            `while True:\n    b = f.read(512)\n    if not b:\n        break\n    h.update(b)\n` +
            `f.close()\nprint(binascii.hexlify(h.digest()).decode())`);
        const got = check.stdout.trim();
        if (got !== sha256Hex) throw new Error(`verify failed for ${path}: expected ${sha256Hex}, board has ${got}`);
    }
}

/** Base64 of bytes without relying on Buffer (works in browsers and Node). */
export function base64(bytes: Uint8Array): string {
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
}
