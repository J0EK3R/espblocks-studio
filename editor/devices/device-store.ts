// device-store.ts - the editor's list of the user's boards (task 224, docs/devices.md).
//
// One physical board appears ONCE, however many ways lead to it (USB cable, Bluetooth, ESP-NOW radio stick, WiFi/MQTT).
// The merge key is the factory id of the chip (12 lower case hex digits = `machine.unique_id()` = the station MAC), which the
// boards report on every transport. A Bluetooth board of an old runtime does not report it; such a board is kept under a
// provisional id `ble:<name>` and merged as soon as the id is learned (or when the default name `ESPBlocks-XXXX` matches the
// last 4 digits of a known id).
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
/** Default board name: ESPBlocks-<last 4 hex digits of the id in upper case>. */
const DEFAULT_NAME_RE = /^ESPBlocks-([0-9A-Fa-f]{4})$/;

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

    constructor(private storage: StorageLike | null, private now: () => number = Date.now) {
        this.load();
    }

    // ---- reading -----------------------------------------------------------------------------------------------

    /** All devices, newest sighting first. */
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
        this.changed();
        return device;
    }

    /** After a scan of one transport: devices of this transport that were not seen are marked offline, the seen ones online. */
    sweep(transport: TransportId, seenIds: string[]): void {
        for (const d of this.devices) {
            const info = d.transports[transport];
            if (info) info.online = seenIds.includes(d.id);
        }
        this.changed();
    }

    /** Marks one device's transport as away (the broker's last will, a failed connection). */
    setOnline(id: string, transport: TransportId, online: boolean | null): void {
        const info = this.get(id)?.transports[transport];
        if (!info) return;
        info.online = online;
        this.changed();
    }

    /** USB: remembers which port belongs to which board (learned by asking the board once). */
    learnUsbPort(portKey: string, id: string): void {
        this.usbMap[portKey] = id;
        this.changed();
    }

    /** The factory id learned for a USB port, if any. */
    usbDevice(portKey: string): string | undefined {
        return this.usbMap[portKey];
    }

    /** USB: the plugged-in known ports are online, the others of a known board are away. */
    usbPresent(portKeys: string[]): void {
        const present = new Set<string>();
        for (const k of portKeys) { const id = this.usbMap[k]; if (id) present.add(id); }
        for (const d of this.devices) {
            const info = d.transports.usb;
            if (!info) continue;
            info.online = present.has(d.id);
            if (info.online) info.lastSeen = this.now();
        }
        this.changed();
    }

    /** Sets or clears (empty text) the local alias. */
    rename(id: string, alias: string): void {
        const d = this.get(id);
        if (!d) return;
        const a = alias.trim();
        if (a) d.alias = a; else delete d.alias;
        this.changed();
    }

    /** Pins the transport used for uploads to this device (null = automatic). */
    prefer(id: string, transport: TransportId | null): void {
        const d = this.get(id);
        if (!d) return;
        if (transport) d.preferred = transport; else delete d.preferred;
        this.changed();
    }

    /** Removes a device from the list (it comes back when a transport sees it again). */
    remove(id: string): void {
        this.devices = this.devices.filter(d => d.id !== id);
        this.selectedIds = this.selectedIds.filter(s => s !== id);
        for (const k of Object.keys(this.usbMap)) if (this.usbMap[k] === id) delete this.usbMap[k];
        this.changed();
    }

    /** Replaces the selection. */
    select(ids: string[]): void {
        this.selectedIds = ids.filter((id, i) => ids.indexOf(id) === i && this.get(id));
        this.changed();
    }

    /** Adds or removes one device from the selection. */
    toggle(id: string, on: boolean): void {
        const rest = this.selectedIds.filter(s => s !== id);
        this.select(on ? [...rest, id] : rest);
    }

    // ---- merging -----------------------------------------------------------------------------------------------

    /** Finds the device an observation belongs to (merging provisional entries) or creates it. */
    private findOrCreate(o: Observation): Device | null {
        const id = o.id ? o.id.toLowerCase() : "";
        if (id) {
            let d = this.get(id);
            if (!d) {
                d = { id, name: o.name || "ESPBlocks-" + id.slice(-4).toUpperCase(), lastSeen: 0, transports: {} };
                this.devices.push(d);
            }
            // provisional Bluetooth entries that are this board: same device name, or the default name's suffix
            for (const p of this.devices.filter(x => x.id.startsWith("ble:") && x !== d)) {
                const pName = String(p.transports.ble?.data?.name || p.id.slice(4));
                if (pName === o.bleName || pName === d.transports.ble?.data?.name || suffixOf(pName) === id.slice(-4)) this.absorb(d, p);
            }
            return d;
        }
        if (o.transport === "ble" && o.bleName) {
            const byName = this.devices.find(d => d.transports.ble?.data?.name === o.bleName || d.id === "ble:" + o.bleName);
            if (byName) return byName;
            const suffix = suffixOf(o.bleName);
            const byDefault = suffix ? this.devices.find(d => isFactoryId(d.id) && d.id.slice(-4) === suffix) : undefined;
            if (byDefault) return byDefault;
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
    }

    // ---- persistence -------------------------------------------------------------------------------------------

    /** Reads the registry; corrupt or foreign data is ignored (an empty list is better than a crash). */
    private load(): void {
        try {
            const raw = this.storage?.getItem(DEVICES_KEY);
            if (!raw) return;
            const j = JSON.parse(raw);
            if (!j || j.v !== 1 || !Array.isArray(j.devices)) return;
            this.devices = j.devices.filter(validDevice);
            this.selectedIds = Array.isArray(j.selected) ? j.selected.filter((s: unknown) => typeof s === "string") : [];
            if (j.usbMap && typeof j.usbMap === "object") this.usbMap = Object.fromEntries(Object.entries(j.usbMap).filter(([, v]) => typeof v === "string")) as { [k: string]: string };
        } catch (e) { /* corrupt: start empty */ }
    }

    /** Saves the registry and tells the listeners. */
    private changed(): void {
        try { this.storage?.setItem(DEVICES_KEY, JSON.stringify({ v: 1, devices: this.devices, selected: this.selectedIds, usbMap: this.usbMap })); } catch (e) { /* storage full or blocked */ }
        for (const l of this.listeners) l();
    }
}

/** The 4 hex digits of a default board name `ESPBlocks-XXXX` (lower case), or "". */
function suffixOf(name: string): string {
    const m = DEFAULT_NAME_RE.exec(name);
    return m ? m[1].toLowerCase() : "";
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
