// mqtt-pipe.ts - a MessagePipe over MQTT topics: the secure channel's messages are published to `<base>/req` and arrive
// on `<base>/res` (base = root/channel/board id). The broker connection (MqttSession) outlives the pipe so the
// reconnect after the board restarted does not need a new WebSocket.

import { MessagePipe } from "../secure/channel";
import { BleError } from "../upload/protocol-link";
import { MqttOptions, MqttWs } from "./mqtt-ws";

/** One broker connection of the editor with a subscription to one board's `res` topic. */
export class MqttSession {
    private ws: MqttWs | null = null;
    onRes: ((m: Uint8Array) => void) | null = null;
    onLost: (() => void) | null = null;

    constructor(private url: string, private opts: MqttOptions, private base: string) { }

    /** Connects (once) and subscribes to the board's res topic. */
    async ensure(): Promise<void> {
        if (this.ws) return;
        const ws = new MqttWs(this.url, this.opts);
        ws.onMessage = (topic, payload) => { if (topic === this.base + "/res") this.onRes?.(payload); };
        ws.onClose = () => { this.ws = null; this.onLost?.(); };
        await ws.connect();
        this.ws = ws;
        await ws.subscribe(this.base + "/res");
    }

    publishReq(m: Uint8Array): void {
        if (!this.ws) throw new BleError("The broker connection is closed.");
        this.ws.publish(this.base + "/req", m);
    }

    /** Ends the broker connection. */
    close(): void {
        const ws = this.ws;
        this.ws = null;
        ws?.close();
    }
}

/** Messages to / from one board through a broker session. */
export class MqttPipe implements MessagePipe {
    onMessage: ((message: Uint8Array) => void) | null = null;
    onClose: (() => void) | null = null;

    constructor(private session: MqttSession) { }

    async open(): Promise<void> {
        this.session.onRes = m => this.onMessage?.(m);
        this.session.onLost = () => this.onClose?.();
        await this.session.ensure();
    }

    async send(message: Uint8Array): Promise<void> {
        this.session.publishReq(message);
    }

    /** Detaches from the session (the broker connection stays for the reconnect; MqttConnection.close() ends it). */
    close(): void {
        this.session.onRes = null;
        this.session.onLost = null;
    }
}
