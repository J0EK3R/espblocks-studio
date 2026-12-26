// channel.ts - the secure channel as a ProtocolLink: any transport that can move opaque messages (a MessagePipe)
// gets authenticated, encrypted and replay protected upload sessions (contract: docs/secure-channel.md).
//
// `SecureChannelLink` does the handshake (two fresh nonces), seals every protocol frame into one envelope and opens
// the board's envelopes. It never sees the transport: ESP-NOW (via the radio stick), MQTT or any future plugin only
// implement `MessagePipe`.

import { BleError, ProtocolLink } from "../upload/protocol-link";
import { BYE, DATA, SessionKeys, buildHs1, parseHandshakeReply } from "./crypto";

/** What a transport must provide: unreliable, unordered, size limited messages in both directions. */
export interface MessagePipe {
    /** Opens the transport (e.g. tells the stick which board and channel). */
    open(): Promise<void>;
    /** Sends one message to the board. Resolves when handed to the medium (not when delivered). */
    send(message: Uint8Array): Promise<void>;
    /** Closes the transport. */
    close(): void;
    /** Set by the link: called for every message from the board. */
    onMessage: ((message: Uint8Array) => void) | null;
    /** Set by the link: called when the transport itself dies (stick unplugged, broker gone). */
    onClose: (() => void) | null;
}

/** Options of a secure link. */
export interface SecureLinkOptions {
    /** Largest wire frame per message (ESP-NOW 200). */
    maxFrame: number;
    /** Time to wait for the answer to one HS1. */
    handshakeMs?: number;
    /** HS1 transmissions before giving up (a lost HS1 or HS2 is repeated). */
    handshakeTries?: number;
    /** Request timeout (a lost control message is not retransmitted: the caller sees a timeout and retries). */
    timeoutMs?: number;
    /** Wait for a DATA window acknowledge before a sync frame asks for it again (a lost last frame of a window). */
    ackWaitMs?: number;
}

/** A link over a MessagePipe, end to end secured. */
export class SecureChannelLink extends ProtocolLink {
    private keys: SessionKeys | null = null;
    private out = 0;
    private lastIn = 0;
    private reply: ((m: Uint8Array) => void) | null = null;
    private opts: Required<SecureLinkOptions>;

    constructor(private pipe: MessagePipe, private master: Uint8Array, private bid: string, private label: string, opts: SecureLinkOptions) {
        super(opts.timeoutMs ?? 8000);
        this.opts = { handshakeMs: 1500, handshakeTries: 4, timeoutMs: 8000, ackWaitMs: 1500, ...opts };
        this.ackWaitMs = this.opts.ackWaitMs;
    }

    get name(): string {
        return this.label;
    }

    get maxWrite(): number {
        return this.opts.maxFrame;
    }

    protected async openTransport(): Promise<void> {
        this.keys = null;
        this.out = this.lastIn = 0;
        this.pipe.onMessage = m => void this.onMessage(m);
        this.pipe.onClose = () => this.lost();
        await this.pipe.open();
        try {
            this.keys = await this.handshake();
        } catch (e) {
            this.pipe.close();
            throw e;
        }
    }

    /** HS1 -> HS2 with repeats; BUSY and a missing answer become clear errors. */
    private async handshake(): Promise<SessionKeys> {
        const cn = crypto.getRandomValues(new Uint8Array(16));
        const hs1 = await buildHs1(this.master, this.bid, cn);
        for (let i = 0; i < this.opts.handshakeTries; i++) {
            const got = new Promise<{ kind: "hs2"; bn: Uint8Array } | { kind: "busy" } | null>(resolve => {
                const t = setTimeout(() => { this.reply = null; resolve(null); }, this.opts.handshakeMs);
                this.reply = m => {
                    void parseHandshakeReply(this.master, this.bid, cn, m).then(r => {
                        if (!r) return;                      // not for us / bad tag: keep waiting for the timer
                        clearTimeout(t);
                        this.reply = null;
                        resolve(r);
                    });
                };
            });
            await this.pipe.send(hs1);
            const r = await got;
            if (r && r.kind === "busy") throw new BleError(`${this.label} is in use by another editor (or a session ended less than 30 seconds ago). Try again in a moment.`);
            if (r && r.kind === "hs2") return SessionKeys.derive(this.master, this.bid, cn, r.bn);
        }
        throw new BleError(`${this.label} did not answer: it is off, out of range, on another channel, or it has a different access code.`);
    }

    private async onMessage(msg: Uint8Array): Promise<void> {
        if (this.reply) this.reply(msg);
        if (!this.keys) return;
        const r = await this.keys.open(msg);
        if (!r || r.type !== DATA || r.seq <= this.lastIn) return;      // forged, replayed or reordered: dropped
        this.lastIn = r.seq;
        this.pushMessage(r.plain);
    }

    protected async writeBytes(bytes: Uint8Array): Promise<void> {
        if (!this.keys) throw new BleError("The secure channel is not open.");
        await this.pipe.send(await this.keys.seal(DATA, ++this.out, bytes));
    }

    protected closeTransport(): void {
        const keys = this.keys;
        if (keys && this.connected) {
            // best effort: tell the board the session is over so a second editor does not get BUSY for 30 s
            void keys.seal(BYE, ++this.out, new Uint8Array(0)).then(m => this.pipe.send(m)).catch(() => { }).then(() => this.pipe.close());
        } else {
            this.pipe.close();
        }
        this.keys = null;
    }

    /** After FINISH the board resets: this session is dead, the console reconnects with a new handshake. */
    async finishRestart(): Promise<void> {
        this.keys = null;
        this.connected = false;
        this.pipe.close();
    }
}


