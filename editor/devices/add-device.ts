// add-device.ts - the "Add device" flow of the Devices panel (task 239, docs/devices.md "Adding a board").
//
// Pure logic with injected dependencies, so it is unit tested without a browser. The four transports differ:
//   USB, Bluetooth   one board: connect briefly, read id / board type / runtime version, record it, disconnect. Nothing is
//                    written to the board, no program is uploaded.
//   WiFi, Radio      discovery transports (nobody connects to one board): set the transport up when needed, then run the
//                    normal scan; every verified board it finds is added by the scan itself.
// The browser's USB / Bluetooth chooser needs the user's tap: the caller starts addDevice() directly from the click handler and
// the probe starts the chooser as its first await (nothing is awaited before it).

import { Device, DeviceStore, TRANSPORT_NAMES } from "./device-store";
import { ProbeResult } from "../transport/registry";

/** The four ways to add a board. */
export type AddKind = "usb" | "ble" | "mqtt" | "espnow";

/** What happened. `cancelled`/`nothing`/`needs-setup` are no errors; `failed` is shown as a problem. */
export interface AddResult {
    status: "added" | "updated" | "cancelled" | "nothing" | "needs-setup" | "failed";
    /** One line for the user. */
    message: string;
    /** The board that was added or updated (USB / Bluetooth). */
    device?: Device;
    /** USB: the board has no runtime yet - the UI offers the flasher. */
    offerFlash?: boolean;
}

/** What the flow needs from the editor. */
export interface AddDeps {
    store: DeviceStore;
    /** Short connection to one board (USB / Bluetooth): chooser, read, disconnect. Rejects when the user cancels the chooser. */
    probe(kind: "usb" | "ble"): Promise<ProbeResult>;
    /** Runs the normal scan of WiFi or Radio; resolves with the number of boards found and the scan's note. */
    discover(kind: "mqtt" | "espnow"): Promise<{ count: number; note: string }>;
    /** Whether WiFi (profile + broker) or Radio (access code + stick) is set up. */
    isConfigured(kind: "mqtt" | "espnow"): boolean;
    /** Opens the setup dialog of a transport. */
    setup(kind: "mqtt" | "espnow"): void;
    /** True while an upload or another connection uses the transports. */
    busy(): boolean;
    /** The runtime version the editor installs (a board with another one is updated by the next upload). */
    runtimeVersion: string;
    /** Name of the board type selected in the editor. */
    editorBoard(): string;
    /** Error text of an exception for the user. */
    explain(e: unknown): string;
}

/** True when the exception means "the user closed the browser's chooser without choosing". */
export function isChooserCancel(e: unknown): boolean {
    const x = e as { name?: string; message?: string } | null;
    return !!x && (x.name === "NotFoundError" || x.name === "AbortError" || /no device selected|chooser.*(cancel|dismiss)|user cancelled/i.test(String(x.message || "")));
}

/** Short name of the transport for messages ("USB", "Bluetooth"). */
function transportName(kind: "usb" | "ble"): string {
    return TRANSPORT_NAMES[kind];
}

/** "runtime current" / "runtime differs ..." / "no runtime yet" for the result line. */
function runtimeText(fw: string, current: string): string {
    if (!fw) return "no runtime installed yet";
    return fw === current ? "runtime current" : "runtime differs from the editor's (the next upload updates it)";
}

/** Records a probed board in the list and builds the result line. */
function record(kind: "usb" | "ble", p: ProbeResult, deps: AddDeps): AddResult {
    const before = new Set(deps.store.list().map(d => d.id));
    const device = deps.store.observe(kind === "usb"
        ? { transport: "usb", id: p.id, boardTitle: p.boardTitle, fw: p.fw, data: p.data }
        : { transport: "ble", id: p.id || undefined, bleName: p.bleName, boardTitle: p.boardTitle, fw: p.fw, online: null });
    if (!device) return { status: "failed", message: "The device list is full: remove a board first." };
    if (kind === "usb" && p.id && p.data?.portKey) deps.store.learnUsbPort(String(p.data.portKey), p.id);
    const name = deps.store.displayName(device);
    const type = p.boardTitle || "Board";
    const notes: string[] = [];
    if (!p.id) notes.push("added by its Bluetooth name; it shows its id after the next update or USB connection");
    if (kind === "ble") notes.push("the PIN is asked at the first upload");
    if (kind === "usb") notes.push("if a program was running, it is stopped now: press Restart to run it again");
    const edit = deps.editorBoard();
    if (p.boardTitle && edit && p.boardTitle !== edit) notes.push(`this is a ${p.boardTitle}, the editor is set to ${edit}: switch the board type before uploading`);
    const verb = before.has(device.id) ? `Already in the list: ${name} - updated` : `Added ${type} "${name}"`;
    return {
        status: before.has(device.id) ? "updated" : "added", device,
        offerFlash: kind === "usb" && !p.fw,
        message: `${verb} (${transportName(kind)}), ${runtimeText(p.fw, deps.runtimeVersion)}. ${notes.map(n => n[0].toUpperCase() + n.slice(1)).join(". ")}.`
    };
}

/** Add by USB or Bluetooth: one board. */
async function addOne(kind: "usb" | "ble", deps: AddDeps): Promise<AddResult> {
    try {
        return record(kind, await deps.probe(kind), deps);
    } catch (e) {
        if (isChooserCancel(e)) return { status: "cancelled", message: "Nothing chosen." };
        const noRuntime = (e as Error)?.name === "NoMicroPythonError";
        return { status: "failed", message: deps.explain(e), offerFlash: kind === "usb" && noRuntime };
    }
}

/** Add by WiFi or Radio: set up if needed, then scan. */
async function addByScan(kind: "mqtt" | "espnow", deps: AddDeps): Promise<AddResult> {
    const name = kind === "mqtt" ? "WiFi" : "Radio";
    if (!deps.isConfigured(kind)) {
        deps.setup(kind);
        return { status: "needs-setup", message: `${name} is not set up yet: finish the setup, then press Add device again.` };
    }
    try {
        const r = await deps.discover(kind);
        const found = r.count === 0
            ? `No boards found over ${name}. The board needs ${name} set up with the same ${kind === "mqtt" ? "channel and access code" : "access code"}; after a restart it can take up to a minute to show up.`
            : `${r.count} board${r.count === 1 ? "" : "s"} found over ${name} and added to the list.`;
        return { status: r.count === 0 ? "nothing" : "added", message: r.note ? `${found} ${r.note}` : found };
    } catch (e) {
        return { status: isChooserCancel(e) ? "cancelled" : "failed", message: isChooserCancel(e) ? "Nothing chosen." : deps.explain(e) };
    }
}

/** Adds a board over `kind`. Never writes to a board; the connection is closed (or was the editor's own) when it returns. */
export async function addDevice(kind: AddKind, deps: AddDeps): Promise<AddResult> {
    if (deps.busy()) return { status: "nothing", message: "Another connection is open: close it (or wait for the upload) and try again." };
    return kind === "usb" || kind === "ble" ? addOne(kind, deps) : addByScan(kind, deps);
}
