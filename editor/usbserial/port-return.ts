// port-return.ts - finds the serial port of a board again after it restarted and came back on the USB bus.
//
// The ESP32-S2 (Web-bit V2) has no USB-serial chip: its USB port is part of the chip and disappears while the board
// restarts. The port object the page holds then dies ("The device has been lost"), although the user already allowed this
// device. Chrome lists the allowed device again in `getPorts()` once it is back, so no permission dialog is needed.
// Rules: the same port object (or the only port with the same USB ids) is taken; when several boards with the same ids are
// plugged in and none of them is the old object, the caller must ask the user: a different board is never taken silently.

import { SerialApi } from "./serial-api";
import { SerialPortLike } from "../webserial/transport";

/** What the helper needs from a port: Web Serial `getInfo()` (also implemented by the WebUSB wrapper). */
type InfoPort = SerialPortLike & { getInfo?: () => { usbVendorId?: number; usbProductId?: number } };

/** Outcome of waitForPort(). */
export type PortReturn =
    | { kind: "port"; port: SerialPortLike }
    | { kind: "ambiguous" }
    | { kind: "gone" };

/** True when both ports report the same USB vendor and product id (unknown ids never match). */
export function sameDevice(a: SerialPortLike, b: SerialPortLike): boolean {
    const x = (a as InfoPort).getInfo?.();
    const y = (b as InfoPort).getInfo?.();
    return !!x && !!y && x.usbVendorId !== undefined && x.usbVendorId === y.usbVendorId && x.usbProductId === y.usbProductId;
}

/**
 * Waits up to `waitMs` for the board behind `old` to come back and returns its port, opened by `open` (a failing open is
 * retried: the device may be listed a moment before it can be opened). "ambiguous" = several boards with the same ids and
 * none of them is the old port object; "gone" = nothing usable in time.
 */
export async function waitForPort(api: SerialApi, old: SerialPortLike, open: (p: SerialPortLike) => Promise<void>,
    waitMs: number, pollMs = 250): Promise<PortReturn> {
    const end = Date.now() + waitMs;
    for (;;) {
        const same = ((await api.getPorts()) as SerialPortLike[]).filter(p => p === old || sameDevice(p, old));
        const exact = same.find(p => p === old);
        if (!exact && same.length > 1) return { kind: "ambiguous" };
        const candidate = exact || same[0];
        if (candidate) {
            try { await open(candidate); return { kind: "port", port: candidate }; } catch (e) { /* not ready yet */ }
        }
        if (Date.now() >= end) return { kind: "gone" };
        await new Promise(r => setTimeout(r, pollMs));
    }
}
