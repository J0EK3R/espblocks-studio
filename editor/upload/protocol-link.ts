// protocol-link.ts - the transport independent half of a link to a board: frame re-assembly, the inbox of replies,
// request / reply with timeouts, HELLO, reconnect.
//
// A transport (Bluetooth, the secure ESP-NOW / MQTT channel, ...) extends `ProtocolLink` and only provides the
// bytes: it implements openTransport / closeTransport / writeBytes and calls pushBytes / pushMessage when data
// arrives and `lost()` when the connection drops. Everything above - authentication, FileStore, Uploader - works on
// the link and never learns which transport it runs on (docs/how-to-add-a-transport.md).

import { E, ERROR_TEXT, Frame, FrameReader, Hello, PROTO, T, encodeFrame, parseHello, readU16, replyOf } from "../ble/protocol";

/** Error of a link or of the board (code = ERROR frame code, 0 = local problem). Historic name: it began as the Bluetooth error. */
export class BleError extends Error {
    constructor(message: string, public code = 0, public frame?: Frame) {
        super(message);
        this.name = "BleError";
    }
}

/** `BleError.code` of a timeout while waiting for a reply (local, the board did not refuse anything). */
export const TIMEOUT_CODE = -1;

/** Readable message of an ERROR frame. */
export function errorFromFrame(f: Frame): BleError {
    const code = f.payload[0];
    if (code === E.LOCKED) return new BleError(`Too many wrong PINs. Try again in ${readU16(f.payload, 1)} seconds.`, code, f);
    return new BleError(`The board refused the request: ${ERROR_TEXT[code] || "error " + code}.`, code, f);
}

/** A link to one board over any transport. */
export abstract class ProtocolLink {
    private reader = new FrameReader();
    private inbox: Frame[] = [];
    private wake: (() => void) | null = null;
    connected = false;
    /** Called for console frames (program output). */
    onConsole: ((data: Uint8Array) => void) | null = null;
    /** Called when the connection is lost. */
    onDisconnect: (() => void) | null = null;
    hello: Hello | null = null;
    /**
     * How long to wait for the acknowledge of a DATA window before asking again (a sync frame). Byte stream transports
     * never lose a frame, so they wait the full request timeout; lossy ones (radio) lower it.
     */
    ackWaitMs: number;
    /**
     * Lossy transports (radio): after this many ms without a reply the request is sent again, unchanged (0 = never; byte
     * stream transports such as USB and Bluetooth do not lose frames and keep 0).
     */
    repeatMs = 0;
    /** Repeats of one request before the plain timeout takes over. */
    maxRepeats = 3;

    constructor(protected timeoutMs = 20000) {
        this.ackWaitMs = timeoutMs;
    }

    /** Name shown to the user (device name, board name). */
    abstract get name(): string;
    /** Largest wire frame the editor may write in one piece. */
    abstract get maxWrite(): number;
    /**
     * Sends the most recent request again, byte for byte. Returns false when the transport cannot (the default).
     * The repeat must be the identical message (the board recognises it by its sequence number and answers from a cache),
     * never a newly sealed one.
     */
    protected async repeatLast(): Promise<boolean> {
        return false;
    }
    /** True only while request() hands its frame to writeBytes(): transports that repeat remember exactly that message
     *  (writeBytes reads and clears it before its first await, so no other frame can be mistaken for the request). */
    protected sendingRequest = false;
    /** True when this link repeats unanswered requests, i.e. the transport loses frames. */
    get lossy(): boolean {
        return this.repeatMs > 0;
    }
    /** Opens the transport (connect, handshake). Must call `markOpen()` through connect(). */
    protected abstract openTransport(): Promise<void>;
    /** Closes the transport on purpose. */
    protected abstract closeTransport(): void;
    /** Writes bytes to the board (one wire frame for message oriented transports). */
    protected abstract writeBytes(bytes: Uint8Array): Promise<void>;

    /** Opens the transport and starts with a clean frame reader and inbox. */
    async connect(): Promise<void> {
        this.reader = new FrameReader();
        this.inbox = [];
        await this.openTransport();
        this.connected = true;
    }

    /** Closes the connection on purpose. */
    disconnect(): void {
        this.connected = false;
        try { this.closeTransport(); } catch (e) { /* already gone */ }
        this.notifyWaiter();
    }

    /** For transports: the connection dropped. */
    protected lost(): void {
        const was = this.connected;
        this.connected = false;
        this.notifyWaiter();
        if (was && this.onDisconnect) this.onDisconnect();
    }

    private notifyWaiter(): void {
        const w = this.wake;
        this.wake = null;
        if (w) w();
    }

    /** For byte stream transports: received bytes (frames may be split or merged). */
    protected pushBytes(bytes: Uint8Array): void {
        this.deliver(this.reader.push(bytes));
    }

    /** For message oriented transports: one message = whole frames; a damaged one cannot disturb later ones. */
    protected pushMessage(bytes: Uint8Array): void {
        this.deliver(new FrameReader().push(bytes));
    }

    private deliver(frames: Frame[]): void {
        for (const f of frames) {
            if (f.type === T.CONSOLE) { if (this.onConsole) this.onConsole(f.payload); } else this.inbox.push(f);
        }
        this.notifyWaiter();
    }

    /** Rejects with a timeout error when `p` does not settle in time. */
    protected withTimeout<V>(p: Promise<V>, what: string): Promise<V> {
        return new Promise<V>((resolve, reject) => {
            const t = setTimeout(() => reject(new BleError(`Timeout while ${what}.`)), this.timeoutMs);
            p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
        });
    }

    /** Writes one frame. */
    async send(type: number, payload: Uint8Array = new Uint8Array(0)): Promise<void> {
        if (!this.connected) throw new BleError("The connection to the board was lost.");
        await this.withTimeout(this.writeBytes(encodeFrame(type, payload)), "sending to the board");
    }

    /** Removes and returns the first inbox frame matching `pred`; null when none is there right now. */
    takeNow(pred: (f: Frame) => boolean): Frame | null {
        const i = this.inbox.findIndex(pred);
        return i < 0 ? null : this.inbox.splice(i, 1)[0];
    }

    /** Drops all inbox frames matching `pred` (stale replies after a resynchronisation). */
    drop(pred: (f: Frame) => boolean): void {
        this.inbox = this.inbox.filter(f => !pred(f));
    }

    /** Waits for the first frame matching `pred`; rejects on disconnect or timeout. */
    async take(pred: (f: Frame) => boolean, what: string, timeoutMs = this.timeoutMs): Promise<Frame> {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            const f = this.takeNow(pred);
            if (f) return f;
            if (!this.connected) throw new BleError("The connection to the board was lost.");
            const left = deadline - Date.now();
            if (left <= 0) throw new BleError(`Timeout while ${what}.`, TIMEOUT_CODE);
            await new Promise<void>(resolve => {
                const t = setTimeout(() => { this.wake = null; resolve(); }, Math.min(left, 200));
                this.wake = () => { clearTimeout(t); resolve(); };
            });
        }
    }

    /** Sends a command and returns the payload of its reply; an ERROR frame becomes a BleError. */
    async request(type: number, payload: Uint8Array = new Uint8Array(0), what = "waiting for the board"): Promise<Uint8Array> {
        this.drop(f => f.type === T.ERROR);                       // stale errors of an earlier resynchronisation
        this.sendingRequest = true;
        try { await this.send(type, payload); } finally { this.sendingRequest = false; }
        const f = await this.takeReply(x => x.type === replyOf(type) || x.type === T.ERROR, what);
        if (f.type === T.ERROR) throw errorFromFrame(f);
        return f.payload;
    }

    /**
     * Waits for the reply of the request that was just sent. On a lossy transport (`repeatMs` > 0) the identical message is
     * sent again every `repeatMs` while nothing came back, at most `maxRepeats` times; the total wait stays `timeoutMs`
     * (a slow request such as FILE_END on a big file must not fail earlier than without repeats).
     */
    private async takeReply(pred: (f: Frame) => boolean, what: string): Promise<Frame> {
        const deadline = Date.now() + this.timeoutMs;
        for (let sent = 0; ; sent++) {
            const left = deadline - Date.now();
            const last = sent >= this.maxRepeats || this.repeatMs <= 0;
            try {
                return await this.take(pred, what, last ? left : Math.min(left, this.repeatMs));
            } catch (e) {
                if (last || !(e instanceof BleError) || e.code !== TIMEOUT_CODE || !(await this.repeatLast())) throw e;
            }
        }
    }

    /** HELLO: learns frame size, nonce, salt and whether a PIN is needed. */
    async sayHello(): Promise<Hello> {
        const hello = parseHello(await this.request(T.HELLO, new Uint8Array(0), "greeting the board"));
        if (hello.proto !== PROTO) throw new BleError(`The board speaks upload protocol ${hello.proto}, this editor needs ${PROTO}. Update the runtime over USB.`);
        this.hello = hello;
        return hello;
    }

    /** Resolves when the connection drops (the board resets after FINISH) or after `ms`. */
    async waitForDisconnect(ms: number): Promise<boolean> {
        const end = Date.now() + ms;
        while (this.connected && Date.now() < end) await new Promise(r => setTimeout(r, 50));
        return !this.connected;
    }

    /** After FINISH: the board resets about 300 ms later. Byte stream transports wait for the drop, then close. */
    async finishRestart(): Promise<void> {
        await this.waitForDisconnect(5000);
        this.disconnect();
    }

    /** True while reconnect() loops: a transport must not add retries of its own then (the loop is the retry). */
    protected reconnecting = false;

    /** Re-opens the connection after the board restarted; retries until `ms` have passed. */
    async reconnect(ms: number): Promise<void> {
        const end = Date.now() + ms;
        let last: unknown = null;
        this.reconnecting = true;
        try {
            while (Date.now() < end) {
                try { await this.connect(); return; } catch (e) { last = e; await new Promise(r => setTimeout(r, 700)); }
            }
        } finally {
            this.reconnecting = false;
        }
        throw last instanceof Error ? last : new BleError("The board did not come back.");
    }
}
