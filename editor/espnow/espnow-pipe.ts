// espnow-pipe.ts - a MessagePipe over the radio stick: one board, one channel, secure messages as ESP-NOW packets.

import { MessagePipe } from "../secure/channel";
import { SerialBridge } from "./serial-bridge";

/** Messages to / from one board (MAC as 12 hex digits) through a stick. */
export class StickPipe implements MessagePipe {
    onMessage: ((message: Uint8Array) => void) | null = null;
    onClose: (() => void) | null = null;

    constructor(private bridge: SerialBridge, private mac: string, private channel: number) { }

    /** Locks the stick on the board's channel. */
    async open(): Promise<void> {
        this.bridge.onRx = (mac, _rssi, data) => { if (mac === this.mac) this.onMessage?.(data); };
        this.bridge.onLost = () => this.onClose?.();                 // the stick was unplugged: the link ends at once
        await this.bridge.open(this.mac, this.channel);
    }

    /** One message; resolves when the stick has tried (a message nobody acknowledged is simply lost, the protocol repairs that). */
    async send(message: Uint8Array): Promise<void> {
        await this.bridge.tx(this.mac, message);
    }

    close(): void {
        this.bridge.onRx = null;
        this.bridge.onLost = null;
        void this.bridge.close(this.mac).catch(() => { });
    }
}
