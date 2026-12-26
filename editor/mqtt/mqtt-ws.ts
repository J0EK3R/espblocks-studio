// mqtt-ws.ts - a small MQTT 3.1.1 client over WebSocket for the browser (docs/mqtt-upload.md).
//
// Only what the wireless upload needs: CONNECT (user / password, last will), SUBSCRIBE with + and # filters,
// PUBLISH QoS 0 with retain, PINGREQ keep-alive and DISCONNECT. No mqtt.js (bundle size, Node polyfills, licences).
// MQTT packets may be split or merged by WebSocket frames, so incoming bytes go through a packet parser.

import { BleError } from "../upload/protocol-link";

const CONNECT = 0x10, CONNACK = 0x20, PUBLISH = 0x30, SUBSCRIBE = 0x82, SUBACK = 0x90, PINGREQ = 0xC0, DISCONNECT = 0xE0;

/** The part of the browser WebSocket this client uses (tests pass a fake). */
export interface WsLike {
    binaryType: string;
    send(data: Uint8Array): void;
    close(): void;
    onopen: (() => void) | null;
    onmessage: ((ev: { data: ArrayBuffer }) => void) | null;
    onclose: (() => void) | null;
    onerror: (() => void) | null;
}

/** Options of one broker connection. */
export interface MqttOptions {
    clientId: string;
    user?: string;
    password?: string;
    keepaliveS?: number;
    /** Creates the WebSocket (default: the browser's, with the "mqtt" sub-protocol). */
    makeSocket?: (url: string) => WsLike;
}

/** Message handler: topic, payload, retained flag. */
export type MqttHandler = (topic: string, payload: Uint8Array, retained: boolean) => void;

/** Length prefixed UTF-8 string. */
function utf8(text: string): Uint8Array {
    const b = new TextEncoder().encode(text);
    const out = new Uint8Array(2 + b.length);
    out[0] = b.length >> 8; out[1] = b.length & 255;
    out.set(b, 2);
    return out;
}

/** MQTT "remaining length" varint. */
function varint(n: number): number[] {
    const out: number[] = [];
    do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n);
    return out;
}

/** header byte + remaining length + body parts. */
function packet(header: number, ...parts: Uint8Array[]): Uint8Array {
    const len = parts.reduce((a, p) => a + p.length, 0);
    const head = [header, ...varint(len)];
    const out = new Uint8Array(head.length + len);
    out.set(head, 0);
    let pos = head.length;
    for (const p of parts) { out.set(p, pos); pos += p.length; }
    return out;
}

/** True when the page may open this broker address (wss everywhere, ws only for localhost or on http pages). */
export function brokerUrlProblem(url: string, pageProtocol: string): string {
    let u: URL;
    try { u = new URL(url); } catch (e) { return "The broker address is not a valid URL (example: wss://broker.hivemq.com:8884/mqtt)."; }
    if (u.protocol !== "wss:" && u.protocol !== "ws:") return "The broker address must start with wss:// (or ws:// for localhost).";
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
    if (u.protocol === "ws:" && !local && pageProtocol === "https:") return "This page is served over https: the browser only allows wss:// broker addresses (ws:// is for localhost).";
    return "";
}

/** One MQTT connection over a WebSocket. */
export class MqttWs {
    onMessage: MqttHandler | null = null;
    onClose: (() => void) | null = null;
    private ws: WsLike | null = null;
    private buf = new Uint8Array(0);
    private pid = 0;
    private acks = new Map<number, (code: number) => void>();
    private connack: ((code: number) => void) | null = null;
    private timer: ReturnType<typeof setInterval> | null = null;
    private closed = false;
    private will: { topic: string; payload: Uint8Array; retain: boolean } | null = null;

    constructor(private url: string, private opts: MqttOptions) { }

    /** Message the broker publishes when this client dies; before connect(). */
    setWill(topic: string, payload: string, retain: boolean): void {
        this.will = { topic, payload: new TextEncoder().encode(payload), retain };
    }

    /** Opens the WebSocket and the MQTT session; rejects with a readable error. */
    async connect(timeoutMs = 8000): Promise<void> {
        const ws = this.opts.makeSocket ? this.opts.makeSocket(this.url) : (new WebSocket(this.url, "mqtt") as unknown as WsLike);
        ws.binaryType = "arraybuffer";
        this.ws = ws;
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => { this.dispose(); reject(new BleError(`The broker ${this.url} did not answer (wrong address, certificate not trusted, or the port is not shared).`)); }, timeoutMs);
            const fail = (m: string) => { clearTimeout(timer); this.dispose(); reject(new BleError(m)); };
            ws.onerror = () => fail(`Could not reach the broker ${this.url} (wrong address, certificate not trusted, mixed content or no network).`);
            ws.onclose = () => { if (!this.closed) fail(`The broker ${this.url} closed the connection.`); else this.onClose?.(); };
            ws.onmessage = ev => this.feed(new Uint8Array(ev.data));
            this.connack = code => {
                clearTimeout(timer);
                if (code === 0) resolve(); else fail(code === 4 || code === 5 ? "The broker refused the user name / password." : `The broker refused the connection (code ${code}).`);
            };
            ws.onopen = () => ws.send(this.connectPacket());
        });
        // from here on a close is a loss
        ws.onclose = () => { if (!this.closed) { this.closed = true; this.stopTimer(); this.onClose?.(); } };
        const ka = this.opts.keepaliveS ?? 30;
        this.timer = setInterval(() => this.send(packet(PINGREQ)), ka * 500);
    }

    private connectPacket(): Uint8Array {
        const o = this.opts;
        const ka = o.keepaliveS ?? 30;
        let flags = 0x02;                                              // clean session
        const payload: Uint8Array[] = [utf8(o.clientId)];
        if (this.will) {
            flags |= 0x04 | (this.will.retain ? 0x20 : 0);
            const w = this.will.payload;
            payload.push(utf8(this.will.topic), new Uint8Array([w.length >> 8, w.length & 255]), w);
        }
        if (o.user) {
            flags |= 0x80;
            payload.push(utf8(o.user));
            if (o.password) { flags |= 0x40; payload.push(utf8(o.password)); }
        }
        return packet(CONNECT, utf8("MQTT"), new Uint8Array([4, flags, 0, ka]), ...payload);
    }

    private send(data: Uint8Array): void {
        if (this.ws && !this.closed) this.ws.send(data);
    }

    /** Subscribes (QoS 0); resolves on the SUBACK (so retained messages follow right after), rejects when the broker refuses (0x80). */
    subscribe(filter: string): Promise<void> {
        this.pid = (this.pid % 65535) + 1;
        const id = this.pid;
        const done = new Promise<void>((resolve, reject) => {
            const t = setTimeout(() => reject(new BleError("The broker did not confirm the subscription.")), 8000);
            this.acks.set(id, code => {
                clearTimeout(t);
                if (code === 0x80) reject(new BleError(`The broker refused the subscription to ${filter} (no permission: check the broker's ACL).`));
                else resolve();
            });
        });
        this.send(packet(SUBSCRIBE, new Uint8Array([id >> 8, id & 255]), utf8(filter), new Uint8Array([0])));
        return done;
    }

    /** Publishes with QoS 0. */
    publish(topic: string, payload: Uint8Array | string, retain = false): void {
        const data = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
        this.send(packet(PUBLISH | (retain ? 1 : 0), utf8(topic), data));
    }

    /** Ends the session politely (no last will). */
    close(): void {
        if (this.closed) return;
        this.send(packet(DISCONNECT));
        this.dispose();
    }

    private stopTimer(): void {
        if (this.timer) { clearInterval(this.timer); this.timer = null; }
    }

    private dispose(): void {
        this.closed = true;
        this.stopTimer();
        try { this.ws?.close(); } catch (e) { /* already closed */ }
    }

    /** Incoming bytes: whole MQTT packets are handled, a partial one waits for more. */
    private feed(data: Uint8Array): void {
        const merged = new Uint8Array(this.buf.length + data.length);
        merged.set(this.buf, 0);
        merged.set(data, this.buf.length);
        this.buf = merged;
        for (;;) {
            let n = 0, shift = 0, i = 1;
            for (;;) {
                if (i >= this.buf.length) return;
                const b = this.buf[i++];
                n += (b & 0x7F) * Math.pow(2, shift);
                if (!(b & 0x80)) break;
                shift += 7;
            }
            if (this.buf.length < i + n) return;
            const head = this.buf[0], body = this.buf.slice(i, i + n);
            this.buf = this.buf.slice(i + n);
            this.handle(head, body);
        }
    }

    private handle(head: number, body: Uint8Array): void {
        const kind = head & 0xF0;
        if (kind === CONNACK) this.connack?.(body[1]);
        else if (kind === SUBACK) { const id = (body[0] << 8) | body[1]; this.acks.get(id)?.(body[2]); this.acks.delete(id); }
        else if (kind === PUBLISH) {
            const tl = (body[0] << 8) | body[1];
            const topic = new TextDecoder().decode(body.slice(2, 2 + tl));
            let pos = 2 + tl;
            if ((head >> 1) & 3) pos += 2;
            this.onMessage?.(topic, body.slice(pos), !!(head & 1));
        }
    }
}
