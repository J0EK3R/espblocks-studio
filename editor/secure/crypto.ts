// crypto.ts - the secure channel primitives on WebCrypto (contract: docs/secure-channel.md).
//
// AES-256-CTR + HMAC-SHA256 (16 byte tag), encrypt-then-MAC, a two nonce handshake and per-direction keys. The board
// side is runtime/espbits/_seccha.py; both are tested against test/vectors/secure-vectors.json, which scripts/
// gen-secure-vectors.js produces with an independent implementation (node crypto).

export const VER = 1;
export const HS1 = 1, HS2 = 2, DATA = 3, BYE = 4, BUSY = 5;
export const TAG = 16;
/** ver, type, seq u32. */
export const HEAD = 6;
/** Bytes an envelope adds to the plain bytes. */
export const OVERHEAD = HEAD + TAG;
export const PBKDF2_ITERATIONS = 100000;

const enc = new TextEncoder();

/** Concatenates byte arrays. */
function cat(...parts: (Uint8Array | string)[]): Uint8Array {
    const bytes = parts.map(p => typeof p === "string" ? enc.encode(p) : p);
    const out = new Uint8Array(bytes.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of bytes) { out.set(p, o); o += p.length; }
    return out;
}

/** Big endian u32. */
function u32be(v: number): Uint8Array {
    return new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
}

function readU32be(b: Uint8Array, at: number): number {
    return ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
}

/** Lower case hex. */
export function hex(b: Uint8Array): string {
    return Array.from(b).map(x => x.toString(16).padStart(2, "0")).join("");
}

/** Bytes of a hex string. */
export function unhex(h: string): Uint8Array {
    const out = new Uint8Array(h.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
    return out;
}

/** Constant time comparison. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    let d = 0;
    for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
    return d === 0;
}

/** master = PBKDF2-HMAC-SHA256(access code, salt, 100000 iterations, 32 bytes). Only `master` is ever sent to a board. */
export async function deriveMaster(code: string, saltHex: string): Promise<Uint8Array> {
    const key = await crypto.subtle.importKey("raw", enc.encode(code), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unhex(saltHex), iterations: PBKDF2_ITERATIONS }, key, 256);
    return new Uint8Array(bits);
}

/** HMAC-SHA256 over the concatenated parts (strings are UTF-8). */
export async function hmac(key: Uint8Array, ...parts: (Uint8Array | string)[]): Promise<Uint8Array> {
    const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return new Uint8Array(await crypto.subtle.sign("HMAC", k, cat(...parts)));
}

/** Key of the handshake and presence messages. */
export function hsKey(master: Uint8Array): Promise<Uint8Array> {
    return hmac(master, "espblocks-hs-v1");
}

/** Authentication tag of a presence beacon body (the board computes the same). */
export async function beaconTag(master: Uint8Array, bid: string, body: Uint8Array): Promise<Uint8Array> {
    return (await hmac(await hsKey(master), "beacon", bid, body)).slice(0, TAG);
}

/** True when a beacon's tag proves that the board knows the same access code. */
export async function beaconValid(master: Uint8Array, bid: string, body: Uint8Array, tag: Uint8Array): Promise<boolean> {
    return sameBytes(await beaconTag(master, bid, body), tag);
}

/** The HS1 message of the host. */
export async function buildHs1(master: Uint8Array, bid: string, cn: Uint8Array): Promise<Uint8Array> {
    const tag = (await hmac(await hsKey(master), "hs1", bid, cn)).slice(0, TAG);
    return cat(new Uint8Array([VER, HS1]), u32be(0), cn, tag);
}

/** Result of parsing a reply to HS1. */
export type HandshakeReply = { kind: "hs2"; bn: Uint8Array } | { kind: "busy" } | null;

/** Checks an HS2 / BUSY message for our `cn`; null when it is something else or its tag is wrong. */
export async function parseHandshakeReply(master: Uint8Array, bid: string, cn: Uint8Array, msg: Uint8Array): Promise<HandshakeReply> {
    const kh = await hsKey(master);
    if (msg.length >= HEAD + 16 && msg[0] === VER && sameBytes(msg.slice(HEAD, HEAD + 16), cn)) {
        if (msg[1] === HS2 && msg.length === HEAD + 16 + 16 + TAG) {
            const bn = msg.slice(HEAD + 16, HEAD + 32);
            const tag = (await hmac(kh, "hs2", bid, cn, bn)).slice(0, TAG);
            return sameBytes(tag, msg.slice(-TAG)) ? { kind: "hs2", bn } : null;
        }
        if (msg[1] === BUSY && msg.length === HEAD + 16 + TAG) {
            const tag = (await hmac(kh, "busy", bid, cn)).slice(0, TAG);
            return sameBytes(tag, msg.slice(-TAG)) ? { kind: "busy" } : null;
        }
    }
    return null;
}

/** The keys of one session, imported once as CryptoKeys. */
export class SessionKeys {
    private constructor(
        private encH2b: CryptoKey, private macH2b: CryptoKey, private encB2h: CryptoKey, private macB2h: CryptoKey) { }

    /** Derives the four keys from the master key, the board id and both nonces. */
    static async derive(master: Uint8Array, bid: string, cn: Uint8Array, bn: Uint8Array): Promise<SessionKeys> {
        const prk = await hmac(master, "espblocks-session-v1", bid, cn, bn);
        const aes = async (label: string) => crypto.subtle.importKey("raw", await hmac(prk, label), "AES-CTR", false, ["encrypt", "decrypt"]);
        const mac = async (label: string) => crypto.subtle.importKey("raw", await hmac(prk, label), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
        return new SessionKeys(await aes("eh\x01"), await mac("mh\x01"), await aes("eb\x01"), await mac("mb\x01"));
    }

    private async ctr(key: CryptoKey, seq: number, data: Uint8Array): Promise<Uint8Array> {
        if (data.length === 0) return data;
        const counter = cat(u32be(seq), new Uint8Array(12));          // nonce12 = seq | 8 zero bytes, then the u32 block counter
        return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CTR", counter, length: 32 }, key, data));
    }

    private async tag(key: CryptoKey, head: Uint8Array): Promise<Uint8Array> {
        return new Uint8Array(await crypto.subtle.sign("HMAC", key, head)).slice(0, TAG);
    }

    /** Host -> board envelope. */
    async seal(type: number, seq: number, plain: Uint8Array): Promise<Uint8Array> {
        const head = cat(new Uint8Array([VER, type]), u32be(seq), await this.ctr(this.encH2b, seq, plain));
        return cat(head, await this.tag(this.macH2b, head));
    }

    /** Board -> host envelope: tag first (constant time), then decrypt. Returns null for anything that does not verify. */
    async open(msg: Uint8Array): Promise<{ type: number; seq: number; plain: Uint8Array } | null> {
        if (msg.length < OVERHEAD || msg[0] !== VER) return null;
        if (!sameBytes(msg.slice(-TAG), await this.tag(this.macB2h, msg.slice(0, -TAG)))) return null;
        const seq = readU32be(msg, 2);
        return { type: msg[1], seq, plain: await this.ctr(this.encB2h, seq, msg.slice(HEAD, -TAG)) };
    }
}
