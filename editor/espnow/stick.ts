// stick.ts - the radio stick connection of this browser: which serial port it is, opening it, keeping it open.
//
// Web Serial cannot tell two boards of the same chip apart, so the editor remembers the USB vendor / product id of the
// stick (set when it was set up) and asks the browser's port chooser when that is not unique.

import { SerialPortLike, SerialTransport } from "../webserial/transport";
import { StorageLike } from "../ble/pin-store";
import { BleError } from "../upload/protocol-link";
import { SerialBridge, StickInfo } from "./serial-bridge";

/** The serial API of the browser (Web Serial or the WebUSB wrapper of usbserial/). */
export type SerialApi = import("../usbserial/serial-api").SerialApi;

interface PortInfo { usbVendorId?: number; usbProductId?: number }
type InfoPort = SerialPortLike & { getInfo?: () => PortInfo };

const KEY = "espblocks.stick";

/** What the user sees when the stick cannot be used (a DOMException "NetworkError" would be read as a Bluetooth problem). */
export const STICK_GONE = "The radio stick is not connected or is used by another program. Plug it in (or close the other program) and try again.";

/** The radio stick of this browser. */
export class StickManager {
    private bridge: SerialBridge | null = null;
    private transport: SerialTransport | null = null;
    info: StickInfo | null = null;

    constructor(private serial: () => SerialApi | null, private storage: StorageLike | null, private onPortError: (e: unknown) => void = () => { }) { }

    /** True when a stick was set up in this browser. */
    known(): boolean {
        try { return !!this.storage?.getItem(KEY); } catch (e) { return false; }
    }

    /** Remembers the identity of the port the stick was set up on. */
    remember(port: SerialPortLike): void {
        const i = (port as InfoPort).getInfo?.() || {};
        try { this.storage?.setItem(KEY, JSON.stringify(i)); } catch (e) { /* not remembered */ }
    }

    /** Forgets the stick (after "Disable stick"). */
    forget(): void {
        try { this.storage?.removeItem(KEY); } catch (e) { /* ignore */ }
    }

    private saved(): PortInfo {
        try { return JSON.parse(this.storage?.getItem(KEY) || "{}"); } catch (e) { return {}; }
    }

    /** The remembered port when it is unique among the known ports, else the browser's chooser. */
    async choosePort(): Promise<SerialPortLike> {
        const api = this.serial();
        if (!api) throw new BleError("This browser has no USB serial support (use Chrome or Edge, on Android Chrome with WebUSB).");
        const want = this.saved();
        const match = (await api.getPorts()).filter(p => {
            const i = (p as InfoPort).getInfo?.() || {};
            return (want.usbVendorId === undefined || i.usbVendorId === want.usbVendorId) && (want.usbProductId === undefined || i.usbProductId === want.usbProductId);
        });
        if (match.length === 1) return match[0];
        const filters = want.usbVendorId !== undefined ? [{ usbVendorId: want.usbVendorId, usbProductId: want.usbProductId }] : [];
        return api.requestPort(filters.length ? { filters } : undefined);
    }

    /** Opens the stick (once) and checks that it really is a radio stick. */
    async ensure(): Promise<SerialBridge> {
        if (this.bridge && this.transport?.lost) await this.close();      // the stick was unplugged since: open it again
        if (this.bridge) return this.bridge;
        let t: SerialTransport;
        try {
            const port = await this.choosePort();
            t = new SerialTransport(port);
            await t.open();
        } catch (e) {
            this.onPortError(e);            // offers "Try the other USB method"
            if (e instanceof BleError) throw e;
            throw new BleError(STICK_GONE + " (" + String((e as Error)?.message || e).slice(0, 120) + ")");
        }
        t.onLost = () => { if (this.transport === t) { const b = this.bridge; void this.close(); b?.onLost?.(); } };       // unplugged while idle: forget it at once
        const bridge = new SerialBridge(t);
        try {
            this.info = await bridge.hello();
        } catch (e) {
            await t.close().catch(() => { });
            throw new BleError("The selected port is not a radio stick. Set one up first (Radio button, \"Set up this board as radio stick\"), or choose the right port.");
        }
        this.transport = t;
        this.bridge = bridge;
        return bridge;
    }

    /** Closes the port (the stick keeps running). */
    async close(): Promise<void> {
        const t = this.transport;
        this.bridge?.detach();
        this.bridge = null;
        this.transport = null;
        this.info = null;
        if (t) await t.close().catch(() => { });
    }
}
