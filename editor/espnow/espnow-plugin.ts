// espnow-plugin.ts - ESP-NOW upload through a radio stick as a transport plugin (docs/espnow-upload.md).
//
// discover(): the stick sweeps all channels and relays the boards' beacons; only beacons whose tag verifies with the
// access code of this browser are listed (boards of another code are only counted). open(): StickPipe ->
// SecureChannelLink -> LinkFileStore. If the board does not answer, the plugin searches once more (it may have moved to
// another channel because it joined a WiFi network) before giving up.

import { noSerialReason, serialKind } from "../usbserial/serial-api";
import { LinkFileStore } from "../upload/linkstore";
import { BleError } from "../upload/protocol-link";
import { SecureChannelLink, SecureLinkOptions } from "../secure/channel";
import { beaconValid } from "../secure/crypto";
import { ProfileStore } from "../secure/profile";
import { LinkConnection } from "../transport/link-connection";
import { Availability, Connection, Env, TargetEntry, TransportPlugin, TransportUi } from "../transport/registry";
import { boardSupports } from "../transport/board-transports";
import { StickPipe } from "./espnow-pipe";
import { BeaconHit, SerialBridge, SLOW_SCAN_DWELL_MS } from "./serial-bridge";
import { StickManager } from "./stick";
import { DeviceStore } from "../devices/device-store";
import { recordEspNowScan } from "../devices/presence";

/** Largest protocol frame per ESP-NOW message (runtime/espbits/_enow.py MAX_FRAME). */
export const ESPNOW_MAX_FRAME = 200;
/** A request without a reply is sent again after this long (the radio loses messages; 3 repeats at most). */
export const ESPNOW_REPEAT_MS = 1200;
export const BOARD_NAMES = ["?", "iot:bit", "Matrix-bit", "Web-bit V2", "Fox:bit"];

/** What the plugin needs. */
export interface EspNowHost {
    profile: ProfileStore;
    stick: StickManager;
    /** The device list: every scan and every successful connection is recorded there (task 224). */
    devices?: DeviceStore;
    /** Overrides of the link timing (tests use short timeouts). */
    linkOptions?: Partial<SecureLinkOptions>;
}

/** Decodes a beacon body: board code, name, runtime version, channel. */
export function parseBeacon(body: Uint8Array): { board: number; name: string; fw: string; channel: number } | null {
    try {
        const dec = new TextDecoder();
        const n = body[1];
        const f = body[2 + n];
        return { board: body[0], name: dec.decode(body.slice(2, 2 + n)), fw: dec.decode(body.slice(3 + n, 3 + n + f)), channel: body[3 + n + f] };
    } catch (e) { return null; }
}

/** Signal bars for an rssi value (dBm). */
export function bars(rssi: number): string {
    return rssi >= -55 ? "||||" : rssi >= -67 ? "|||." : rssi >= -75 ? "||.." : rssi >= -85 ? "|..." : "....";
}

/**
 * The channel to open for a board: the most frequent valid (1..13) channel among the authenticated beacon bodies; a board
 * that reported nothing usable falls back to the channel the stick was on when it heard the board (`hop`, may be off by a few).
 */
export function boardChannel(reported: number[], hop: number): number {
    const count = new Map<number, number>();
    for (const c of reported) if (Number.isInteger(c) && c >= 1 && c <= 13) count.set(c, (count.get(c) || 0) + 1);
    let best = hop, n = 0;
    for (const [c, k] of count) if (k > n) { best = c; n = k; }
    return best;
}

/** Result of one scan: verified boards and the number of boards that belong to another access code. */
export interface ScanResult {
    entries: TargetEntry[];
    foreign: number;
}

/** Scans through the stick and keeps the beacons that verify with `master`. */
export async function scanBoards(bridge: SerialBridge, master: Uint8Array, sweeps = 3): Promise<ScanResult> {
    let hits = await bridge.scan(sweeps);
    // A board that is slow to answer a probe (measured: the iot:bit with a Web:Bit V2 as stick, 2 of 12 scans) is missed by a
    // 40 ms dwell; a long dwell finds it but costs time and disturbed the other direction in the bench, so it is only the second try.
    if (!hits.length) hits = await bridge.scan(sweeps, SLOW_SCAN_DWELL_MS);
    // Only beacons whose tag verifies are used. A board answers a probe after a random delay, so the stick has often hopped
    // to the next channel when the beacon arrives: the channel the stick reports (`hop`) is NOT the board's channel (measured:
    // the board on channel 1 was reported on 2 to 5, and opening that channel lost about 17 of 25 requests). The board's real
    // channel is inside the authenticated beacon body.
    const found = new Map<string, { hit: BeaconHit; info: NonNullable<ReturnType<typeof parseBeacon>>; channels: number[] }>();
    let foreign = 0;
    const foreignMacs = new Set<string>();
    for (const h of hits) {
        const info = parseBeacon(h.body);
        if (!info || !(await beaconValid(master, h.mac, h.body, h.tag))) { foreignMacs.add(h.mac); continue; }
        const old = found.get(h.mac);
        if (!old) found.set(h.mac, { hit: h, info, channels: [info.channel] });
        else {
            old.channels.push(info.channel);
            if (h.rssi > old.hit.rssi) { old.hit = h; old.info = info; }       // the loudest beacon names the board and its signal
        }
    }
    for (const mac of foreignMacs) if (!found.has(mac)) foreign++;
    const entries: TargetEntry[] = [];
    for (const [mac, f] of found) {
        const channel = boardChannel(f.channels, f.hit.channel);
        entries.push({ id: mac, label: f.info.name, detail: `${BOARD_NAMES[f.info.board] || "?"}, channel ${channel}, signal ${bars(f.hit.rssi)}`, data: { channel, board: f.info.board, title: BOARD_NAMES[f.info.board] || "", fw: f.info.fw } });
    }
    entries.sort((a, b) => a.label.localeCompare(b.label));
    return { entries, foreign };
}

/** The ESP-NOW plugin. */
export function espnowPlugin(host: EspNowHost): TransportPlugin {
    return {
        id: "espnow",
        label: "Radio (ESP-NOW)",
        availability(env: Env): Availability {
            if (!boardSupports(env.board, "espnow")) return { state: "unavailable", reason: `The ${env.boardTitle} cannot use ESP-NOW.` };
            if (!serialKind(env.nav)) return { state: "unavailable", reason: "The radio stick needs USB serial: " + noSerialReason(env.nav) };
            const profile = !!host.profile.get();
            const stick = host.stick.known();
            const configured = profile || stick;
            if (!profile) return { state: "needs-setup", reason: "No access code yet: use the Radio button to create one.", configured };
            if (!stick) return { state: "needs-setup", reason: "No radio stick set up: plug a spare board into USB and set it up in the Radio dialog.", configured };
            return { state: "ready", configured };
        },
        async discover(_env: Env, ui: TransportUi): Promise<{ entries: TargetEntry[]; note?: string }> {
            const master = await host.profile.master();
            if (!master) throw new BleError("No access code: open the Radio dialog first.");
            ui.log("searching for boards ...");
            const { entries, foreign } = await scanBoards(await host.stick.ensure(), master);
            if (host.devices) recordEspNowScan(host.devices, entries);
            const note = foreign ? `${foreign} board(s) with another access code in range.` : undefined;
            return { entries, note };
        },
        async open(_env: Env, target: TargetEntry | null, ui: TransportUi): Promise<Connection> {
            if (!target) throw new BleError("No board chosen.");
            const master = await host.profile.master();
            if (!master) throw new BleError("No access code: open the Radio dialog first.");
            const bridge = await host.stick.ensure();
            let channel = (target.data as { channel: number }).channel;
            const make = () => new SecureChannelLink(new StickPipe(bridge, target.id, channel), master, target.id, `Radio: ${target.label}`,
                { maxFrame: ESPNOW_MAX_FRAME, repeatMs: ESPNOW_REPEAT_MS, ...host.linkOptions });
            let link = make();
            try {
                await link.connect();
            } catch (e) {
                // the board may have moved to another channel (it joined a WiFi network): look for it once more
                ui.log("board did not answer, searching on all channels ...");
                const again = (await scanBoards(bridge, master, 2)).entries.find(x => x.id === target.id);
                if (!again) throw e;
                channel = (again.data as { channel: number }).channel;
                link = make();
                await link.connect();
            }
            host.devices?.observe({ transport: "espnow", id: target.id, name: target.label, data: { channel } });
            const store = new LinkFileStore(link);
            store.onProgress = m => ui.log(m);
            const conn = new LinkConnection("espnow", `Radio: ${target.label}`, link, store, async l => { await l.sayHello(); });
            conn.targetId = target.id;
            return conn;
        }
    };
}
