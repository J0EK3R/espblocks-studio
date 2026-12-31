// device-store.ts - the editor's list of the user's boards (task 224, docs/devices.md).
//
// One physical board appears ONCE, however many ways lead to it (USB cable, Bluetooth, ESP-NOW radio stick, WiFi/MQTT).
// The merge key is the factory id of the chip (12 lower case hex digits = `machine.unique_id()` = the station MAC), which the
// boards report on every transport. A Bluetooth board of an old runtime does not report it; such a board is kept under a
// provisional id `ble:<name>` and merged only when one connection shows its id (the default name is NOT used for merging: the
// Bluetooth name is built from the Bluetooth MAC, which is not the base MAC the id is made of; review B3).
//
// This file is pure logic (no DOM, no network): the registry persists as JSON in a StorageLike (localStorage in the browser).
// It never stores secrets: no PIN, no key, no broker password, no WiFi data - those stay in their own stores.

import { StorageLike } from "../ble/pin-store";

/** The transports a device can be reached over. */
export type TransportId = "usb" | "ble" | "espnow" | "mqtt";

/** Order of preference when several transports are online: WiFi, radio, Bluetooth, cable. */
export const TRANSPORT_ORDER: TransportId[] = ["mqtt", "espnow", "ble", "usb"];

/** Short names of the transports for badges and messages. */
export const TRANSPORT_NAMES: { [t in TransportId]: string } = { usb: "USB", ble: "Bluetooth", espnow: "Radio", mqtt: "WiFi" };

/** localStorage key of the registry. */
export const DEVICES_KEY = "espblocks.devices.v1";

/** What is known about one transport of one device. */
export interface TransportInfo {
    /** When the board was last seen (or connected) over this transport (ms since 1970). */
    lastSeen: number;
    /** true = reachable now, false = known to be away, null = cannot tell (Bluetooth: the browser cannot scan). */
    online: boolean | null;
    /** Transport specific, non secret data (ble: device name, espnow: channel, mqtt: channel + root, usb: port key). */
    data?: { [key: string]: string | number };
}

/** One board in the list. */
export interface Device {
    /** Factory id (12 hex digits) or the provisional `ble:<name>`. */
    id: string;
    /** Local alias given by the user (never written to the board). */
    alias?: string;
    /** The name the board reports. */
    name: string;
    /** Board type as the editor names it (e.g. "Fox:bit"). */
    boardTitle?: string;
    /** Runtime version (content hash) the board reported last. */
    fw?: string;
    /** Latest sighting over any transport. */
    lastSeen: number;
    transports: { [t in TransportId]?: TransportInfo };
    /** Transport the user pinned for uploads (null/undefined = automatic order). */
    preferred?: TransportId;
}

/** Something a transport saw or did: the input of DeviceStore.observe(). */
export interface Observation {
    transport: TransportId;
    /** Factory id when the transport knows it. */
    id?: string;
    /** Bluetooth: the advertised device name (used when the id is unknown). */
    bleName?: string;
    /** Name the board reports. */
    name?: string;
    boardTitle?: string;
    fw?: string;
    /** Default true; false/null = seen as offline / state unknown (does not refresh lastSeen). */
    online?: boolean | null;
    data?: { [key: string]: string | number };
}

/** A consumer of observations (the plugins call this when they see or connect to a board). */
export type DeviceObserver = (o: Observation) => void;

/** Status of a whole device. */
export type DeviceStatus = "online" | "offline" | "unknown";

/** Matches a factory id. */
const ID_RE = /^[0-9a-f]{12}$/;
/** Most boards the registry holds (a flood of foreign presence must not grow it without limit). */
export const MAX_DEVICES = 200;

/** True for a real (12 hex digit) factory id. */
export function isFactoryId(id: string): boolean {
    return ID_RE.test(id);
}

/** The registry. */
export class DeviceStore {
    private devices: Device[] = [];
    private selectedIds: string[] = [];
    /** USB port key (vendor:product:index) -> factory id, learned when a port was identified. */
    private usbMap: { [portKey: string]: string } = {};
    private listeners: (() => void)[] = [];
    /** Ids this tab changed since the last save (only those overwrite what another tab stored). */
    private dirty = new Set<string>();
    /** Ids this tab removed (they must not come back from another tab's copy). */
    private removed = new Set<string>();
    /** True when this tab changed the selection since the last save. */
    private selectionDirty = false;

    constructor(private storage: StorageLike | null, private now: () => number = Date.now) {
        this.load();
    }

    // ---- reading -----------------------------------------------------------------------------------------------

    /** All devices, by name. */
    list(): Device[] {
        // by name, not by last seen: rows must not jump under a finger while the list refreshes
        return [...this.devices].sort((a, b) => this.displayName(a).localeCompare(this.displayName(b), undefined, { numeric: true }) || a.id.localeCompare(b.id));
    }

    /** The device with this id. */
    get(id: string): Device | undefined {
        return this.devices.find(d => d.id === id);
    }

    /** Name shown in the list: the alias, else the reported name. */
    displayName(d: Device): string {
        return d.alias || d.name;
    }

    /** Ids of the selected devices (upload targets), in list order. */
    selected(): string[] {
        return this.selectedIds.filter(id => this.get(id));
    }

    /** online when any transport is reachable, offline when all known ones are away, else unknown. */
    status(d: Device): DeviceStatus {
        const infos = Object.values(d.transports) as TransportInfo[];
        if (infos.some(i => i.online === true)) return "online";
        if (infos.length > 0 && infos.every(i => i.online === false)) return "offline";
        return "unknown";
    }

    /**
     * The transport an upload should use: the pinned one when it is not known to be away, else the first online one in
     * TRANSPORT_ORDER, else the first of unknown state (Bluetooth / USB cannot be scanned). null = no way is known to work.
     */
    bestTransport(d: Device): TransportId | null {
        const usable = (t: TransportId) => !!d.transports[t] && d.transports[t]!.online !== false;
        if (d.preferred && usable(d.preferred)) return d.preferred;
        return TRANSPORT_ORDER.find(t => d.transports[t]?.online === true) || TRANSPORT_ORDER.find(usable) || null;
    }

    // ---- changes -----------------------------------------------------------------------------------------------

    /** Calls `fn` after every change (the panel redraws). Returns the unsubscribe function. */
    onChange(fn: () => void): () => void {
        this.listeners.push(fn);
        return () => { this.listeners = this.listeners.filter(l => l !== fn); };
    }

    /** Records a sighting: creates the device or merges it into the known one. Returns the device. */
    observe(o: Observation): Device | null {
        // an id that comes from a board or the network is checked: anything but 12 hex digits is not an id (review B2)
        if (o.id !== undefined && !isFactoryId(String(o.id).toLowerCase())) o = { ...o, id: undefined };
        const device = this.findOrCreate(o);
        if (!device) return null;
        const t = o.transport;
        const online = o.online === undefined ? true : o.online;
        const old = device.transports[t];
        // a sighting as online / unknown-but-connected refreshes the time; "seen offline" only changes the state
        const lastSeen = online === false ? (old?.lastSeen ?? 0) : this.now();
        const bleName = t === "ble" && o.bleName ? { name: o.bleName } : {};     // Bluetooth entries remember the device name
        device.transports[t] = { lastSeen, online, data: { ...(old?.data || {}), ...(o.data || {}), ...bleName } };
        if (o.name) device.name = o.name;
        if (o.boardTitle) device.boardTitle = o.boardTitle;
        if (o.fw) device.fw = o.fw;
        device.lastSeen = Math.max(0, ...(Object.values(device.transports) as TransportInfo[]).map(i => i.lastSeen));
        this.changed([device.id]);
        return device;
    }

    /** After a scan of one transport: devices of this transport that were not seen are marked offline, the seen ones online. */
    sweep(transport: TransportId, seenIds: string[]): void {
        const touched: string[] = [];
        for (const d of this.devices) {
            const info = d.transports[transport];
            if (info) { info.online = seenIds.includes(d.id); touched.push(d.id); }
        }
        this.changed(touched);
    }

    /** Marks one device's transport as away (the broker's last will, a failed connection). */
    setOnline(id: string, transport: TransportId, online: boolean | null): void {
        const info = this.get(id)?.transports[transport];
        if (!info) return;
        info.online = online;
        this.changed([id]);
    }

    /** USB: remembers which port belongs to which board (learned by asking the board once). */
    learnUsbPort(portKey: string, id: string): void {
        if (!isFactoryId(id)) return;
        this.usbMap[portKey] = id;
        this.changed();
    }

    /** The factory id learned for a USB port, if any. */
    usbDevice(portKey: string): string | undefined {
        return this.usbMap[portKey];
    }

    /**
     * USB: a port key is only "vendor:product#position among equal ports", and the position shifts when another cable is
     * unplugged. So a plugged-in port NEVER makes a board "online" (it only says "a cable may be there": state unknown);
     * online is set when a connection read the board's own id. No port with that key = away.
     */
    usbPresent(portKeys: string[]): void {
        const present = new Set<string>();
        for (const k of portKeys) { const id = this.usbMap[k]; if (id) present.add(id); }
        const touched: string[] = [];
        for (const d of this.devices) {
            const info = d.transports.usb;
            if (!info) continue;
            const online = present.has(d.id) ? null : false;
            if (info.online === online) continue;                    // nothing new: no save, no redraw of the open Devices panel
            info.online = online;
            touched.push(d.id);
        }
        if (touched.length) this.changed(touched);
    }

    /** Sets or clears (empty text) the local alias. */
    rename(id: string, alias: string): void {
        const d = this.get(id);
        if (!d) return;
        const a = alias.trim();
        if (a) d.alias = a; else delete d.alias;
        this.changed([id]);
    }

    /** Pins the transport used for uploads to this device (null = automatic). */
    prefer(id: string, transport: TransportId | null): void {
        const d = this.get(id);
        if (!d) return;
        if (transport) d.preferred = transport; else delete d.preferred;
        this.changed([id]);
    }

    /** Removes a device from the list (it comes back when a transport sees it again). */
    remove(id: string): void {
        this.devices = this.devices.filter(d => d.id !== id);
        this.selectedIds = this.selectedIds.filter(s => s !== id);
        for (const k of Object.keys(this.usbMap)) if (this.usbMap[k] === id) delete this.usbMap[k];
        this.removed.add(id);
        this.dirty.delete(id);
        this.selectionDirty = true;
        this.changed();
    }

    /** Replaces the selection. */
    select(ids: string[]): void {
        this.selectedIds = ids.filter((id, i) => ids.indexOf(id) === i && this.get(id));
        this.selectionDirty = true;
        this.changed();
    }

    /** Adds or removes one device from the selection. */
    toggle(id: string, on: boolean): void {
        const rest = this.selectedIds.filter(s => s !== id);
        this.select(on ? [...rest, id] : rest);
    }

    /** Re-reads the stored registry (another tab changed it): this tab's own unsaved changes win per entry. */
    reload(): void {
        this.merge(this.read());
        for (const l of this.listeners) l();
    }

    // ---- merging -----------------------------------------------------------------------------------------------

    /** Finds the device an observation belongs to (merging provisional entries) or creates it. */
    private findOrCreate(o: Observation): Device | null {
        const id = o.id ? o.id.toLowerCase() : "";
        if (id) {
            let d = this.get(id);
            if (!d) {
                if (this.devices.length >= MAX_DEVICES) return null;
                d = { id, name: o.name || "ESPBlocks-" + id.slice(-4).toUpperCase(), lastSeen: 0, transports: {} };
                this.devices.push(d);
                this.removed.delete(id);
            }
            // provisional Bluetooth entries that are this board: the same Bluetooth device name (exact match only)
            for (const p of this.devices.filter(x => x.id.startsWith("ble:") && x !== d)) {
                const pName = String(p.transports.ble?.data?.name || p.id.slice(4));
                if (pName === o.bleName || pName === d.transports.ble?.data?.name) this.absorb(d, p);
            }
            return d;
        }
        if (o.transport === "ble" && o.bleName) {
            const byName = this.devices.find(d => d.transports.ble?.data?.name === o.bleName || d.id === "ble:" + o.bleName);
            if (byName) return byName;
            if (this.devices.length >= MAX_DEVICES) return null;
            const d: Device = { id: "ble:" + o.bleName, name: o.bleName, lastSeen: 0, transports: { ble: { lastSeen: 0, online: null, data: { name: o.bleName } } } };
            this.devices.push(d);
            return d;
        }
        return null;                                    // a transport that cannot tell which board it saw: nothing to record
    }

    /** Moves everything of the provisional device `p` into `d` and deletes `p`. */
    private absorb(d: Device, p: Device): void {
        for (const t of TRANSPORT_ORDER) {
            const mine = d.transports[t], theirs = p.transports[t];
            if (theirs && (!mine || theirs.lastSeen > mine.lastSeen)) d.transports[t] = { ...theirs, data: { ...(mine?.data || {}), ...(theirs.data || {}) } };
        }
        if (p.alias && !d.alias) d.alias = p.alias;
        if (p.preferred && !d.preferred) d.preferred = p.preferred;
        this.selectedIds = this.selectedIds.map(s => s === p.id ? d.id : s).filter((s, i, a) => a.indexOf(s) === i);
        this.devices = this.devices.filter(x => x !== p);
        this.removed.add(p.id);
        this.dirty.delete(p.id);
    }

    // ---- persistence -------------------------------------------------------------------------------------------

    /** Reads the stored registry; corrupt or foreign data gives null (an empty list is better than a crash). */
    private read(): { devices: Device[]; selected: string[]; usbMap: { [k: string]: string } } | null {
        try {
            const raw = this.storage?.getItem(DEVICES_KEY);
            if (!raw) return null;
            const j = JSON.parse(raw);
            if (!j || j.v !== 1 || !Array.isArray(j.devices)) return null;
            const usbMap = j.usbMap && typeof j.usbMap === "object"
                ? Object.fromEntries(Object.entries(j.usbMap).filter(([, v]) => typeof v === "string" && isFactoryId(v as string))) as { [k: string]: string } : {};
            return {
                devices: j.devices.filter(validDevice).slice(0, MAX_DEVICES),
                selected: Array.isArray(j.selected) ? j.selected.filter((x: unknown) => typeof x === "string") : [],
                usbMap
            };
        } catch (e) { return null; }
    }

    /** First load: the stored registry, with the online states forgotten (they were true only while the saving tab ran). */
    private load(): void {
        const r = this.read();
        if (!r) return;
        this.devices = r.devices;
        for (const d of this.devices) for (const info of Object.values(d.transports) as TransportInfo[]) info.online = null;
        this.selectedIds = r.selected;
        this.usbMap = r.usbMap;
    }

    /**
     * Merges a stored copy (another tab) into this one: per entry, what this tab changed wins, everything else is taken from
     * the stored copy; entries this tab removed stay removed; entries missing from the stored copy are kept only when this tab
     * created or changed them (otherwise the other tab removed them).
     */
    private merge(r: { devices: Device[]; selected: string[]; usbMap: { [k: string]: string } } | null): void {
        if (!r) return;
        const mine = new Map(this.devices.map(d => [d.id, d]));
        const out: Device[] = [];
        for (const f of r.devices) {
            if (this.removed.has(f.id)) continue;
            const m = mine.get(f.id);
            out.push(m && this.dirty.has(f.id) ? m : f);
            mine.delete(f.id);
        }
        for (const m of mine.values()) if (this.dirty.has(m.id)) out.push(m);      // not in the stored copy: new here, or removed by the other tab
        this.devices = out.slice(0, MAX_DEVICES);
        if (!this.selectionDirty) this.selectedIds = r.selected;
        this.usbMap = { ...r.usbMap, ...this.usbMap };
    }

    /** Saves the registry (merged with what another tab stored meanwhile) and tells the listeners. */
    private changed(touched: string[] = []): void {
        for (const id of touched) this.dirty.add(id);
        try {
            this.merge(this.read());
            this.storage?.setItem(DEVICES_KEY, JSON.stringify({ v: 1, devices: this.devices, selected: this.selectedIds, usbMap: this.usbMap }));
            this.dirty.clear();
            this.removed.clear();
            this.selectionDirty = false;
        } catch (e) { /* storage full or blocked */ }
        for (const l of this.listeners) l();
    }
}

/** Shape check of a stored device. */
function validDevice(d: any): d is Device {
    return !!d && typeof d.id === "string" && typeof d.name === "string" && typeof d.lastSeen === "number" && !!d.transports && typeof d.transports === "object";
}

/** Human text for "last seen": "now", "5 min ago", "3 h ago", "2 d ago" or "never". */
export function ago(ms: number, now: number): string {
    if (!ms) return "never";
    const s = Math.max(0, Math.round((now - ms) / 1000));
    if (s < 60) return "just now";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    return Math.round(s / 86400) + " d ago";
}
