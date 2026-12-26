// link-connection.ts - a `Connection` over a ProtocolLink (Bluetooth, ESP-NOW, MQTT, ...): console frames,
// STOP, reset, and the reconnect after the board restarted. What differs per transport (how to sign in again after the
// restart) is the `afterRestart` callback.

import { T } from "../ble/protocol";
import { LinkFileStore } from "../upload/linkstore";
import { ProtocolLink } from "../upload/protocol-link";
import { Connection, ConsoleSink } from "./registry";

/** Connection over a ProtocolLink. */
export class LinkConnection implements Connection {
    readonly uploadRoot = "";
    targetId?: string;
    private sink: ConsoleSink | null = null;

    /**
     * `afterRestart(link)` runs once the transport is open again (HELLO, PIN login, ...); `restartMs` is how long to keep
     * trying to reach the restarted board.
     */
    constructor(readonly id: string, readonly label: string, readonly link: ProtocolLink, readonly store: LinkFileStore,
        private afterRestart: (link: ProtocolLink) => Promise<void>, private restartMs = 15000) { }

    alive(): boolean {
        return this.link.connected;
    }

    attachConsole(sink: ConsoleSink): void {
        this.sink = sink;
        this.link.onConsole = d => sink.data(d);
        this.link.onDisconnect = () => sink.lost();
    }

    async stopProgram(): Promise<void> {
        await this.link.send(T.STOP).catch(() => { });
    }

    /** Console "Reset": FINISH restarts the board, then the link comes back. */
    async resetBoard(): Promise<void> {
        await this.link.request(T.FINISH, new Uint8Array(0), "restarting the board");
        await this.link.finishRestart();
        await this.afterUpload();
    }

    async afterUpload(): Promise<void> {
        this.sink?.status(`${this.label}: board restarting ...`);
        await this.link.reconnect(this.restartMs);
        await this.afterRestart(this.link);
        this.sink?.status(`${this.label} (running)`);
    }

    async close(): Promise<void> {
        this.link.disconnect();
    }
}
