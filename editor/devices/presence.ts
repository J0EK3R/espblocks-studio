// presence.ts - turns what the transports see (broker presence, radio scans, USB ports) into device list entries (task 224).
//
// The plugins call these helpers from discover() and open(), so every normal Download also keeps the list up to date. All
// inputs are already authenticated by the plugins (presence tags / beacons verified with the user's access code): boards of
// another access code never reach the list.

import type { PresenceResult } from "../mqtt/mqtt-plugin";
import type { MqttSettings } from "../mqtt/settings";
import type { TargetEntry } from "../transport/registry";
import { DeviceStore, MAX_DEVICES } from "./device-store";

/** Records a presence scan of the broker: verified online boards are seen, all other WiFi boards of the list become offline. */
export function recordMqttPresence(store: DeviceStore, r: PresenceResult, s: MqttSettings): void {
    for (const b of r.boards.slice(0, MAX_DEVICES)) {          // a flood of boards cannot grow the list without limit
        store.observe({ transport: "mqtt", id: b.id, name: b.name, boardTitle: b.boardTitle, fw: b.fw, data: { channel: s.channel, root: s.root } });
    }
    store.sweep("mqtt", r.boards.map(b => b.id));
}

/** Records a radio scan: heard boards are seen (name, type, runtime version, channel), the other radio boards become offline. */
export function recordEspNowScan(store: DeviceStore, entries: TargetEntry[]): void {
    for (const e of entries.slice(0, MAX_DEVICES)) {
        const d = (e.data || {}) as { channel?: number; title?: string; fw?: string };
        store.observe({ transport: "espnow", id: e.id, name: e.label, boardTitle: d.title, fw: d.fw, data: d.channel ? { channel: d.channel } : undefined });
    }
    store.sweep("espnow", entries.map(e => e.id));
}

/** Key of a serial port: its USB ids plus its position among the ports with the same ids (ports have no other identity). */
export function usbPortKeys(ports: { getInfo?(): { usbVendorId?: number; usbProductId?: number } }[]): string[] {
    const seen = new Map<string, number>();
    return ports.map(p => {
        const i = p.getInfo ? p.getInfo() : {};
        const base = `${(i.usbVendorId || 0).toString(16)}:${(i.usbProductId || 0).toString(16)}`;
        const n = seen.get(base) || 0;
        seen.set(base, n + 1);
        return `${base}#${n}`;
    });
}
