// blestore.ts - FileStore over the Bluetooth protocol: authentication, resumable file transfer, restart.
//
// Flow of an upload: begin() = HELLO + AUTH (PIN) + BEGIN (the board stops the program); the Uploader then
// reads VERSION, writes the changed files and finally finish() sends FINISH, after which the board resets.
// A damaged or lost DATA frame is detected by the board (offset / CRC), reported once, and the sender
// continues at the offset the board asks for (at most MAX_RETRIES times per file).

import { sha256Hex } from "../webserial/hash";
import { BleError, BleLink, errorFromFrame } from "./bletransport";
import { E, Frame, MAX_WRITE, DATA_OVERHEAD, T, WINDOW, dataPayload, fileBeginPayload, fromHex, hmacSha256, pinKey, readU32, replyOf } from "./protocol";
import { FileStore } from "../upload/filestore";

const MAX_RETRIES = 3;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Asks for the PIN of a board; `wrong` is true after a rejected PIN. Returns null when the user cancels. */
export type PinProvider = (deviceName: string, wrong: boolean) => Promise<string | null>;

/** Raised internally when the board wants the transfer to continue at another offset. */
class Resync extends Error {
    constructor(public expected: number) { super("resync"); }
}

const isTransferError = (f: Frame) => f.type === T.ERROR && (f.payload[0] === E.OFFSET || f.payload[0] === E.CRC);

/**
 * HELLO + AUTH on an open link. Asks `getPin` (first with `firstTry` when given); a wrong PIN asks again.
 * Resolves with the accepted PIN so the caller can remember it.
 */
export async function authenticate(link: BleLink, getPin: PinProvider, firstTry: string | null = null): Promise<string> {
    const hello = await link.sayHello();
    let pin = firstTry;
    let wrong = false;
    for (;;) {
        if (pin === null) {
            pin = await getPin(link.name, wrong);
            if (pin === null) throw new BleError("Cancelled: no PIN entered.");
        }
        const key = await pinKey(hello.salt, pin);
        const answer = await hmacSha256(key, hello.nonce);
        const reply = await link.request(T.AUTH, answer, "checking the PIN");
        if (reply[0] === 1) return pin;
        wrong = true;
        pin = null;
        if (reply[1] === 0) throw new BleError("Too many wrong PINs. Try again in 60 seconds.", E.LOCKED);
    }
}

/** FileStore speaking to a board over an authenticated BleLink. */
export class BleFileStore implements FileStore {
    /** Called with "file n/m" style progress texts (optional). */
    onProgress: ((text: string) => void) | null = null;

    constructor(private link: BleLink, private getPin: PinProvider, private firstPin: string | null = null) { }

    /** PIN that worked (for the PIN store). */
    acceptedPin: string | null = null;

    async begin(): Promise<void> {
        this.acceptedPin = await authenticate(this.link, this.getPin, this.firstPin);
        await this.link.request(T.BEGIN, new Uint8Array(0), "stopping the program");
    }

    async mkdirs(path: string): Promise<void> {
        await this.link.request(T.MKDIR, enc.encode(path), "creating a directory");
    }

    async readText(path: string): Promise<string | null> {
        try {
            return dec.decode(await this.link.request(T.READ, enc.encode(path), "reading a file"));
        } catch (e) {
            if (e instanceof BleError && e.code === E.NOENT) return null;
            throw e;
        }
    }

    async putText(path: string, text: string): Promise<boolean> {
        const bytes = enc.encode(text);
        const sha = await sha256Hex(bytes);
        const st = await this.link.request(T.STAT, enc.encode(path), "checking a file");
        if (st[0] === 1 && readU32(st, 1) === bytes.length && Array.from(st.slice(5)).map(b => b.toString(16).padStart(2, "0")).join("") === sha) return false;
        await this.writeFile(path, bytes, sha);
        return true;
    }

    /** Bytes of file data per DATA frame for the current link. */
    private chunkSize(): number {
        const maxFrame = this.link.hello ? this.link.hello.maxFrame : 20;
        return Math.max(1, Math.min(maxFrame, MAX_WRITE) - DATA_OVERHEAD);
    }

    /** Waits for the acknowledge of `offset`; a transfer error becomes Resync, any other error a BleError. */
    private async waitAck(offset: number): Promise<void> {
        for (;;) {
            const f = await this.link.take(x => x.type === replyOf(T.DATA) || x.type === T.ERROR, "waiting for the board to store data");
            if (f.type === T.ERROR) {
                if (isTransferError(f)) throw new Resync(readU32(f.payload, 1));
                throw errorFromFrame(f);
            }
            if (readU32(f.payload) === offset) return;          // older acknowledges are ignored
        }
    }

    /** Uploads one file with resume-on-error. */
    async writeFile(path: string, bytes: Uint8Array, sha256: string): Promise<void> {
        await this.link.request(T.FILE_BEGIN, fileBeginPayload(bytes.length, fromHex(sha256), path), "starting a file");
        const chunk = this.chunkSize();
        let off = 0;
        let inWindow = 0;
        let retries = 0;
        for (;;) {
            try {
                if (off < bytes.length) {
                    const part = bytes.subarray(off, off + chunk);
                    await this.link.send(T.DATA, dataPayload(off, part));
                    off += part.length;
                    const early = this.link.takeNow(isTransferError);
                    if (early) throw new Resync(readU32(early.payload, 1));
                    if (++inWindow >= WINDOW) { await this.waitAck(off); inWindow = 0; }
                } else {
                    await this.link.send(T.DATA, dataPayload(off, new Uint8Array(0)));      // sync frame: always acknowledged
                    await this.waitAck(off);
                    break;
                }
            } catch (e) {
                if (!(e instanceof Resync)) throw e;
                if (++retries > MAX_RETRIES) throw new BleError(`Transfer of ${path} failed: the data keeps arriving damaged.`);
                off = e.expected;
                inWindow = 0;
                this.link.drop(isTransferError);
                this.onProgress?.(`retrying ${path} at byte ${off}`);
            }
        }
        await this.link.request(T.FILE_END, new Uint8Array(0), "finishing a file");
    }

    async finish(): Promise<void> {
        await this.link.request(T.FINISH, new Uint8Array(0), "restarting the board");
        await this.link.waitForDisconnect(5000);                // the board resets about 300 ms later
        this.link.disconnect();
    }

    async abort(): Promise<void> {
        this.link.disconnect();
    }
}

