// protocol.ts - wire format of the Bluetooth upload protocol (docs/ble-protocol.md), editor side.
//
// Pure functions and constants, no Bluetooth API: frame encode / decode (with a re-assembling reader),
// the HELLO reply parser and the PIN based authentication primitives. The board side is
// runtime/espbits/_bleproto.py; both are tested against each other (test/webserial/ble.test.js).

import { crc32 } from "../webserial/zip";

export const SERVICE_UUID = "e5b10000-5b1e-4b6b-9a52-6573706c6f61";
export const RX_UUID = "e5b10001-5b1e-4b6b-9a52-6573706c6f61";
export const TX_UUID = "e5b10002-5b1e-4b6b-9a52-6573706c6f61";
export const NAME_PREFIX = "ESPBlocks-";

export const PROTO = 1;
/** DATA frames between two acknowledges. */
export const WINDOW = 8;
/** Largest data bytes' frame the editor writes (the board may allow more). */
export const MAX_WRITE = 192;
/** Header bytes of a DATA frame inside the wire frame: length(2) + type(1) + offset(4) + crc(4). */
export const DATA_OVERHEAD = 11;
/** A declared frame length above this is a framing error. */
export const MAX_FRAME_LEN = 600;

/** Frame types (replies are the command + 0x80). */
export const T = {
    HELLO: 0x01, AUTH: 0x02, BEGIN: 0x10, MKDIR: 0x11, FILE_BEGIN: 0x12, DATA: 0x13, FILE_END: 0x14,
    READ: 0x15, STAT: 0x16, FINISH: 0x20, STOP: 0x21, PING: 0x30, CONSOLE: 0xC0, ERROR: 0xFF
} as const;

/** Type of the reply to a command. */
export function replyOf(command: number): number {
    return command + 0x80;
}

/** Error codes of an ERROR frame. */
export const E = {
    AUTH: 1, LOCKED: 2, BAD: 3, PATH: 4, OFFSET: 5, CRC: 6, SHA: 7, NOENT: 8, IO: 9, STATE: 10
} as const;

/** Readable text per error code. */
export const ERROR_TEXT: { [code: number]: string } = {
    1: "not authenticated", 2: "too many wrong PINs", 3: "the board did not understand the message",
    4: "path not allowed", 5: "transfer out of order", 6: "transfer data damaged", 7: "the file was damaged in transfer",
    8: "file not found", 9: "file system error on the board", 10: "message not allowed in this state"
};

/** One decoded frame. */
export interface Frame {
    type: number;
    payload: Uint8Array;
}

/** What the board tells in its HELLO reply. */
export interface Hello {
    proto: number;
    maxFrame: number;
    nonce: Uint8Array;
    authRequired: boolean;
    freeMem: number;
    runtimeVersion: string;
    board: string;
    salt: string;
    /** Factory id of the chip (12 hex digits = the station MAC); "" when the runtime is older than the field. */
    boardId: string;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Encodes a wire frame: u16 length, type, payload. */
export function encodeFrame(type: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
    const out = new Uint8Array(3 + payload.length);
    out[0] = (payload.length + 1) & 255;
    out[1] = (payload.length + 1) >> 8;
    out[2] = type;
    out.set(payload, 3);
    return out;
}

/** Concatenates byte arrays. */
export function concat(...parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
}

/** Little endian u32 bytes. */
export function u32(v: number): Uint8Array {
    return new Uint8Array([v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]);
}

/** Reads a little endian u32 at `at`. */
export function readU32(b: Uint8Array, at = 0): number {
    return (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
}

/** Reads a little endian u16 at `at`. */
export function readU16(b: Uint8Array, at = 0): number {
    return b[at] | (b[at + 1] << 8);
}

/** Payload of a DATA frame: offset, CRC-32 of the bytes, bytes. */
export function dataPayload(offset: number, bytes: Uint8Array): Uint8Array {
    return concat(u32(offset), u32(crc32(bytes)), bytes);
}

/** Payload of FILE_BEGIN: size, SHA-256 (bytes), path. */
export function fileBeginPayload(size: number, sha256: Uint8Array, path: string): Uint8Array {
    return concat(u32(size), sha256, enc.encode(path));
}

/** Parses the payload of a HELLO reply. */
export function parseHello(p: Uint8Array): Hello {
    let at = 24;
    const str = (): string => {
        const n = p[at++];
        const s = dec.decode(p.slice(at, at + n));
        at += n;
        return s;
    };
    const hello = {
        proto: p[0], maxFrame: readU16(p, 1), nonce: p.slice(3, 19), authRequired: p[19] === 1, freeMem: readU32(p, 20),
        runtimeVersion: "", board: "", salt: "", boardId: ""
    };
    hello.runtimeVersion = str();
    hello.board = str();
    hello.salt = str();
    if (at < p.length) hello.boardId = str();         // a trailing field: runtimes before the device list end after the salt
    return hello;
}

/**
 * Re-assembles frames from a byte stream (notifications may split or merge them).
 * A broken length resets the reader and reports `framingError`.
 */
export class FrameReader {
    private buf = new Uint8Array(0);
    framingError = false;

    /** Adds bytes and returns the frames that are complete now. */
    push(data: Uint8Array): Frame[] {
        this.buf = concat(this.buf, data);
        const out: Frame[] = [];
        while (this.buf.length >= 2) {
            const n = readU16(this.buf, 0);
            if (n < 1 || n > MAX_FRAME_LEN) {
                this.buf = new Uint8Array(0);
                this.framingError = true;
                break;
            }
            if (this.buf.length < 2 + n) break;
            out.push({ type: this.buf[2], payload: this.buf.slice(3, 2 + n) });
            this.buf = this.buf.slice(2 + n);
        }
        return out;
    }
}

/** pinKey = SHA-256(utf8(salt) + utf8(pin)). */
export async function pinKey(salt: string, pin: string): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(salt + pin)));
}

/** HMAC-SHA256(key, message). */
export async function hmacSha256(key: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
    const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return new Uint8Array(await crypto.subtle.sign("HMAC", k, message));
}

/** Lower case hex of bytes. */
export function toHex(b: Uint8Array): string {
    return Array.from(b).map(x => x.toString(16).padStart(2, "0")).join("");
}

/** Bytes of a hex string. */
export function fromHex(h: string): Uint8Array {
    const out = new Uint8Array(h.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
    return out;
}

/** The /ble.json text that enables Bluetooth upload on a board (written over USB). */
export async function bleConfigJson(board: string, salt: string, pin: string): Promise<string> {
    return JSON.stringify({ enabled: true, board, salt, pin_hash: toHex(await pinKey(salt, pin)) });
}

/** A random 6 digit PIN. */
export function randomPin(): string {
    const v = new Uint32Array(1);
    crypto.getRandomValues(v);
    return String(v[0] % 1000000).padStart(6, "0");
}

/** A random 16 byte salt as hex. */
export function randomSalt(): string {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return toHex(b);
}
