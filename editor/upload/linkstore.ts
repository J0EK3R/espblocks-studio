// linkstore.ts - FileStore over the upload protocol (docs/ble-protocol.md) on ANY ProtocolLink: resumable file
// transfer, restart. Used by Bluetooth (BleFileStore adds the PIN login) and by the secure transports (ESP-NOW,
// MQTT), which are authenticated by the secure channel, so `authenticateLink` only checks that no PIN is needed.
//
// Flow of an upload: begin() = HELLO + login + BEGIN (the board stops the program); the Uploader then reads
// VERSION, writes the changed files and finally finish() sends FINISH, after which the board resets.
// A damaged or lost DATA frame is detected by the board (offset / CRC), reported once, and the sender
// continues at the offset the board asks for (at most MAX_RETRIES times per file).

import { sha256Hex } from "../webserial/hash";
import { BleError, ProtocolLink, TIMEOUT_CODE, errorFromFrame } from "./protocol-link";
import { DATA_OVERHEAD, E, Frame, T, WINDOW, dataPayload, fileBeginPayload, fromHex, readU32, replyOf } from "../ble/protocol";
import { FileStore } from "./filestore";

const MAX_RETRIES = 3;
/** Times a silent window acknowledge is asked for again (lossy transports) before the upload fails. */
const MAX_ACK_ASKS = 4;
/** How long confirmRestart() keeps trying to reach the board again (it boots in about 5 s). */
const RECONNECT_MS = 20000;
/** After a failed FINISH write: how long the reply may still be on its way (it is sent before the link drops). */
const FINISH_REPLY_GRACE_MS = 1500;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** True when a STAT reply says the file exists with this size and SHA-256. */
function statMatches(st: Uint8Array, size: number, sha: string): boolean {
    return st[0] === 1 && readU32(st, 1) === size && Array.from(st.slice(5)).map(b => b.toString(16).padStart(2, "0")).join("") === sha;
}

/** Raised internally when the board wants the transfer to continue at another offset. */
class Resync extends Error {
    constructor(public expected: number) { super("resync"); }
}

const isTransferError = (f: Frame) => f.type === T.ERROR && (f.payload[0] === E.OFFSET || f.payload[0] === E.CRC);

/** FileStore speaking to a board over a connected ProtocolLink. */
export class LinkFileStore implements FileStore {
    /** Called with "retrying ..." style progress texts (optional). */
    onProgress: ((text: string) => void) | null = null;
    /** How long confirmRestart() keeps trying to reach the board again (tests lower it). */
    restartConfirmMs = RECONNECT_MS;
    /** Size and SHA-256 of every file this upload put on (or found on) the board, for confirmRestart(). */
    private wanted = new Map<string, { size: number; sha: string }>();

    constructor(protected link: ProtocolLink) { }

    /** Logs in. The default (trusted transports) only checks that the board does not ask for a PIN. */
    protected async authenticateLink(): Promise<void> {
        const hello = await this.link.sayHello();
        if (hello.authRequired) throw new BleError("The board asks for a PIN, which this connection does not support.");
    }

    async begin(): Promise<void> {
        this.wanted.clear();
        await this.authenticateLink();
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
        this.wanted.set(path, { size: bytes.length, sha });
        const st = await this.link.request(T.STAT, enc.encode(path), "checking a file");
        if (statMatches(st, bytes.length, sha)) return false;
        await this.writeFile(path, bytes, sha);
        return true;
    }

    /** Bytes of file data per DATA frame for the current link. */
    private chunkSize(): number {
        const maxFrame = this.link.hello ? this.link.hello.maxFrame : 20;
        return Math.max(1, Math.min(maxFrame, this.link.maxWrite) - DATA_OVERHEAD);
    }

    /**
     * Waits for the acknowledge of `offset`; a transfer error becomes Resync, any other error a BleError. When the link
     * is lossy and nothing comes, a sync frame at `offset` asks again: the board either acknowledges it (our window
     * was fine, the acknowledge got lost) or reports at which offset it is (a frame of the window got lost).
     */
    private async waitAck(offset: number): Promise<void> {
        for (let asks = 0; ; asks++) {
            let f: Frame;
            try {
                f = await this.link.take(x => x.type === replyOf(T.DATA) || x.type === T.ERROR, "waiting for the board to store data", this.link.ackWaitMs);
            } catch (e) {
                if (!(e instanceof BleError) || e.code !== TIMEOUT_CODE || asks >= MAX_ACK_ASKS || !this.link.connected) throw e;
                await this.link.send(T.DATA, dataPayload(offset, new Uint8Array(0)));
                continue;
            }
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
        try {
            await this.link.request(T.FINISH, new Uint8Array(0), "restarting the board");
        } catch (e) {
            // A board with a runtime before 0.13.1 resets the chip INSIDE the Bluetooth write handler: it sends its reply, but the
            // link is gone before the write is answered, so the browser rejects the write ("NetworkError", task 232) although the
            // board did what it was told. The reply is the proof: with it the upload is done, without it the error stands.
            const refusedOrSilent = e instanceof BleError && (e.frame !== undefined || e.code === TIMEOUT_CODE);   // an ERROR frame or plain silence: no reply to wait for
            if (!refusedOrSilent && await this.finishReplyArrived()) {
                await this.link.finishRestart();
                return;
            }
            // On a lossy transport the reply may be lost while the board did restart (it resets 300 ms after answering, so it
            // cannot answer our repeats): that is not yet a failure, find out.
            if (!(e instanceof BleError) || e.code !== TIMEOUT_CODE || !this.link.lossy) throw e;
            await this.confirmRestart();
            return;
        }
        await this.link.finishRestart();                        // the board resets about 300 ms later
    }

    /** True when the board's FINISH reply is (or shortly becomes) available although writing the request reported an error. */
    private async finishReplyArrived(): Promise<boolean> {
        try {
            await this.link.take(x => x.type === replyOf(T.FINISH), "waiting for the restart reply", FINISH_REPLY_GRACE_MS);
            return true;
        } catch (e) {
            return false;
        }
    }

    /**
     * No reply to FINISH: open a new session, check that every file of this upload is on the board (size and SHA-256 from
     * STAT) and send FINISH again, so that the board certainly runs the new program. A board that already restarted
     * restarts once more (about 5 s); one that never heard FINISH restarts now. Without that proof the upload fails with
     * the reason; success is never reported on a guess.
     */
    private async confirmRestart(): Promise<void> {
        this.onProgress?.("no answer to the restart request, checking the board ...");
        this.link.disconnect();
        try {
            await this.link.reconnect(this.restartConfirmMs);
            await this.authenticateLink();
            for (const [path, w] of this.wanted) {
                const st = await this.link.request(T.STAT, enc.encode(path), "checking a file");
                if (!statMatches(st, w.size, w.sha)) throw new BleError(`${path} on the board is not the uploaded file.`);
            }
            await this.link.request(T.FINISH, new Uint8Array(0), "restarting the board");
            await this.link.finishRestart();
        } catch (e) {
            this.link.disconnect();
            throw new BleError(`The board did not confirm the restart (${e instanceof Error ? e.message : String(e)})`);
        }
    }

    async abort(): Promise<void> {
        this.link.disconnect();
    }
}
