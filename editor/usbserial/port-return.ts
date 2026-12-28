// port-return.ts - finds the serial port of a board again after it restarted and came back on the USB bus.
//
// The ESP32-S2 (Web-bit V2) has no USB-serial chip: its USB port is part of the chip and disappears while the board
// restarts. The port object the page holds then dies ("The device has been lost"), although the user already allowed this
// device. Chrome lists the allowed device again in `getPorts()` once it is back, so no permission dialog is needed.
//
// Safety rule (a different board must never be taken silently): the browser only tells the USB vendor and product id, not
// which physical board it is. The old port OBJECT is always a safe match. A different object with the same ids is taken only
// when no second board with these ids was ever seen (`PortWatch.idCount` is the highest number of ports with these ids seen
// since the port was chosen, updated on connect events and on every poll) and after it stayed alone for `settleMs`.
// Otherwise the caller must ask the user.

import { SerialApi } from "./serial-api";
import { SerialPortLike } from "../webserial/transport";

/** What the helper needs from a port: Web Serial `getInfo()` (also implemented by the WebUSB wrapper). */
type InfoPort = SerialPortLike & { getInfo?: () => { usbVendorId?: number; usbProductId?: number } };

/** Outcome of waitForPort(). */
export type PortReturn =
    | { kind: "port"; port: SerialPortLike }
    | { kind: "ambiguous" }
    | { kind: "gone" }
    | { kind: "cancelled" };

/** Shared state of one wait: the highest same-id port count seen, and the cancel flag (Disconnect, another port chosen). */
export interface PortWatch {
    /** Highest number of ports with the old port's USB ids that was seen at the same time (at least 1). */
    idCount: number;
    /** Set by the caller to stop the wait; a port opened meanwhile is released. */
    cancelled: boolean;
}

/** What waitForPort needs from its caller. */
export interface WaitOptions {
    /** Opens a candidate (a failing open is retried). */
    open: (p: SerialPortLike) => Promise<void>;
    /** Closes a port that was opened but is no longer wanted (cancelled while opening). */
    release: (p: SerialPortLike) => Promise<void>;
    /** Total time to wait. */
    waitMs: number;
    /** Poll interval. */
    pollMs?: number;
    /** A new object with the same ids must stay alone this long before it is taken. */
    settleMs?: number;
    watch: PortWatch;
}

/** True when both ports report the same USB vendor and product id (unknown ids never match). */
export function sameDevice(a: SerialPortLike, b: SerialPortLike): boolean {
    const x = (a as InfoPort).getInfo?.();
    const y = (b as InfoPort).getInfo?.();
    return !!x && !!y && x.usbVendorId !== undefined && x.usbVendorId === y.usbVendorId && x.usbProductId === y.usbProductId;
}

/** Number of listed ports that are `port` itself or have its USB ids (at least 1: the port in use counts). */
export async function countSameId(api: SerialApi, port: SerialPortLike): Promise<number> {
    const same = ((await api.getPorts()) as SerialPortLike[]).filter(p => p === port || sameDevice(p, port));
    return Math.max(1, same.length);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Lists the ports that may be the old board and records the highest count in the watch. */
async function listSame(api: SerialApi, old: SerialPortLike, watch: PortWatch): Promise<SerialPortLike[]> {
    const same = ((await api.getPorts()) as SerialPortLike[]).filter(p => p === old || sameDevice(p, old));
    watch.idCount = Math.max(watch.idCount, same.length);
    return same;
}

/** Opens `p`; when the wait was cancelled meanwhile the port is released again and "cancelled" is returned. */
async function tryOpen(p: SerialPortLike, o: WaitOptions): Promise<PortReturn | null> {
    try { await o.open(p); } catch (e) { return null; }       // not ready yet
    if (o.watch.cancelled) { try { await o.release(p); } catch (e) { /* ignore */ } return { kind: "cancelled" }; }
    return { kind: "port", port: p };
}

/**
 * Waits for the board behind `old` to come back and returns its opened port. "ambiguous" = a port with the same ids is there
 * but may be another board (more than one board with these ids was seen, or a second one showed up while it settled);
 * "gone" = nothing usable in time; "cancelled" = the caller gave up.
 */
export async function waitForPort(api: SerialApi, old: SerialPortLike, o: WaitOptions): Promise<PortReturn> {
    const end = Date.now() + o.waitMs;
    const pollMs = o.pollMs ?? 250;
    let others = false;                                        // a port with the same ids, not the old object, was listed
    for (;;) {
        if (o.watch.cancelled) return { kind: "cancelled" };
        const same = await listSame(api, old, o.watch);
        const exact = same.find(p => p === old);
        if (exact) {
            const r = await tryOpen(exact, o);
            if (r) return r;
        } else if (same.length > 0) {
            others = true;
            if (o.watch.idCount === 1 && same.length === 1) {
                // the only board with these ids so far came back as a new object: take it once it stays alone
                if (o.settleMs) await sleep(o.settleMs);
                if (o.watch.cancelled) return { kind: "cancelled" };
                const again = await listSame(api, old, o.watch);
                if (o.watch.idCount === 1 && again.length === 1 && !again.includes(old)) {
                    const r = await tryOpen(again[0], o);
                    if (r) return r;
                }
            }
        }
        if (Date.now() >= end) return others ? { kind: "ambiguous" } : { kind: "gone" };
        await sleep(pollMs);
    }
}
