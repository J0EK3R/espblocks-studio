// registry.ts - the editor side of the transport framework (docs/how-to-add-a-transport.md).
//
// A transport is a `TransportPlugin`: it tells whether it can be used for the selected board in this browser
// (`availability`), optionally lists the boards it can reach (`discover`), and opens a `Connection` (`open`) that the
// Download button uses without knowing which transport it is. USB, Bluetooth and ESP-NOW are plugins; adding a
// transport means writing one plugin and registering it in editor/transport/index.ts.

import { FileStore } from "../upload/filestore";
import { StorageLike } from "../ble/pin-store";
import { ProfileStore } from "../secure/profile";

/** Can the transport be used right now? */
export interface Availability {
    state: "ready" | "needs-setup" | "unavailable";
    /** Why not ready (shown in the chooser). */
    reason?: string;
    /** True when the user set the transport up in this browser before (so a failure is shown instead of silently falling back to USB). */
    configured?: boolean;
}

/** What a plugin may look at: the selected board and the browser. */
export interface Env {
    board: string;
    boardTitle: string;
    nav: { bluetooth?: unknown; serial?: unknown; usb?: unknown; userAgent?: string; platform?: string; secure?: boolean; maxTouchPoints?: number; coarsePointer?: boolean; usbMethod?: string };
    storage: StorageLike | null;
    profile: ProfileStore;
}

/** One board a transport can reach (a list entry in the chooser). */
export interface TargetEntry {
    id: string;
    label: string;
    detail?: string;
    /** Transport specific data (ESP-NOW: the channel the board was heard on). */
    data?: unknown;
}

/** Small UI services for plugins (implemented by the extension, faked by tests). */
export interface TransportUi {
    /** Progress text for the console / log. */
    log(text: string): void;
    /** Status line of the console panel. */
    status(text: string): void;
    /** Lets the user pick one entry (a board list). Resolves null when cancelled. */
    pickTarget(title: string, entries: TargetEntry[], note?: string): Promise<TargetEntry | null>;
    /** Asks for the PIN of a Bluetooth board. */
    askPin(deviceName: string, wrong: boolean): Promise<string | null>;
    /** Yes / no question (used before using a board that cannot tell which board it is). Missing = answer no. */
    confirm?(text: string): Promise<boolean>;
}

/** Where a connection reports to: the console panel. */
export interface ConsoleSink {
    /** Program output of the board. */
    data(bytes: Uint8Array): void;
    /** The link broke on its own. */
    lost(): void;
    /** Status line of the console panel. */
    status(text: string): void;
}

/** A live connection to one board over some transport. */
export interface Connection {
    /** Plugin id. */
    readonly id: string;
    /** Name for status lines, e.g. "Bluetooth: ESPBlocks-1A2B". */
    readonly label: string;
    /** Where the Uploader writes. */
    readonly store: FileStore;
    /** True when the transport already shows its own console panel (USB). */
    readonly ownsConsole?: boolean;
    /** Directory prefix of the files on the board: "" on a real board (tests redirect USB). */
    readonly uploadRoot: string;
    /** True while the connection is usable. */
    alive(): boolean;
    /** Program output, loss notification and status lines go to the sink. */
    attachConsole(sink: ConsoleSink): void;
    /** Console buttons. */
    stopProgram(): Promise<void>;
    resetBoard(): Promise<void>;
    /** After the upload: the board restarts, the transport reconnects and the console continues. Throws when it cannot. */
    afterUpload(): Promise<void>;
    /** Ends the connection and releases the port / device. */
    close(): Promise<void>;
    /** Id of the chosen board (remembered by the plugin for the next time). */
    targetId?: string;
}

/** What a short probe of one board learned (Add device, task 239). Nothing was written to the board. */
export interface ProbeResult {
    /** Factory id (12 hex digits) or "" when the board cannot tell (old runtime). */
    id: string;
    /** Bluetooth: the advertised device name. */
    bleName?: string;
    /** Board type shown in the list ("" = not reported). */
    boardTitle: string;
    /** Runtime version (content hash) on the board ("" = no runtime). */
    fw: string;
    /** Transport specific data for the list entry (USB: the port key). */
    data?: { [key: string]: string | number };
}

/** A transport. */
export interface TransportPlugin {
    id: string;
    /** Name in the chooser and in messages. */
    label: string;
    availability(env: Env): Availability;
    /** Boards this transport can reach right now; omit for transports that choose their own (Bluetooth: the browser's chooser). */
    discover?(env: Env, ui: TransportUi): Promise<{ entries: TargetEntry[]; note?: string }>;
    /**
     * Add device: connects briefly, reads id / board type / runtime version and closes again; never writes to the board.
     * Must start the browser's chooser before any other await (the user's tap is needed). Throws when the board cannot be reached.
     */
    probe?(env: Env): Promise<ProbeResult>;
    /** Opens a connection. `target` comes from discover() (or is null). */
    open(env: Env, target: TargetEntry | null, ui: TransportUi): Promise<Connection>;
}

const plugins: TransportPlugin[] = [];

/** Registers a transport (a second registration of the same id replaces the first). */
export function registerTransport(plugin: TransportPlugin): void {
    const i = plugins.findIndex(p => p.id === plugin.id);
    if (i >= 0) plugins[i] = plugin; else plugins.push(plugin);
}

/** Removes all plugins (tests). */
export function clearTransports(): void {
    plugins.length = 0;
}

/** The plugin with this id, if registered. */
export function getTransport(id: string): TransportPlugin | undefined {
    return plugins.find(p => p.id === id);
}

/** Every plugin with its availability for the environment, in registration order. */
export function listTransports(env: Env): { plugin: TransportPlugin; availability: Availability }[] {
    return plugins.map(plugin => ({ plugin, availability: plugin.availability(env) }));
}

/**
 * Which plugin the Download button should use without asking: the remembered one, the only usable one, or null when
 * the user has to choose. USB-only users never see a chooser (the behaviour before wireless upload existed).
 */
export function autoChoice(list: { plugin: TransportPlugin; availability: Availability }[], remembered: string | null): TransportPlugin | null {
    if (remembered) {
        const hit = list.find(e => e.plugin.id === remembered);
        if (hit) return hit.plugin;
    }
    const wirelessInUse = list.some(e => e.plugin.id !== "usb" && (e.availability.state === "ready" || (e.availability.configured && e.availability.state === "unavailable")));
    if (!wirelessInUse) return list.find(e => e.plugin.id === "usb")?.plugin ?? null;
    const ready = list.filter(e => e.availability.state === "ready");
    return ready.length === 1 ? ready[0].plugin : null;
}
