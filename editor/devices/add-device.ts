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
import { titleOfBoard } from "./board-titles";

/** The four ways to add a board. */
export type AddKind = "usb" | "ble" | "mqtt" | "espnow";

/** What happened. `cancelled`/`nothing`/`needs-setup` are no errors; `failed` is shown as a problem. */
export interface AddResult {
    status: "added" | "updated" | "cancelled" | "nothing" | "needs-setup" | "failed";
    /** One line for the user. */
    message: string;
    /** The board that was added or updated (USB / Bluetooth). */
    device?: Device;
    /** USB: no runtime (or no MicroPython at all) - the UI offers the flasher (as the only way when MicroPython does not answer). */
    offerFlash?: boolean;
    /**
     * USB: MicroPython answered and the runtime is missing ("install") or is another one than this studio's ("replace"): the UI
     * offers the direct install (task 250). The runtime version is a hash: it says "different", never "older" or "newer".
     */
    offerRuntime?: "install" | "replace";
}

/** What to do with a board after it was probed over USB (task 250). */
export type RuntimeAction = "install" | "replace" | "current" | "flash";

/**
 * The decision of the Add device result: no MicroPython answer -> only the flasher helps; MicroPython without runtime -> install;
 * another runtime version -> replace (the hash has no order, so no "older" / "newer"); the editor's version -> nothing to do. `fw` is the version read from the board ("" = none).
 */
export function runtimeAction(micropython: boolean, fw: string, current: string): RuntimeAction {
    if (!micropython) return "flash";
    if (!fw) return "install";
    return fw === current ? "current" : "replace";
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
    /**
     * Installs the runtime on the listed USB board (task 250): reopens its port, checks the board's id, writes only the runtime
     * (user files stay), restarts the board, closes the port and updates the list entry. Must be called directly from a tap.
     * Rejects when the board cannot be reached or is another board.
     */
    installRuntime(deviceId: string, log: (line: string) => void): Promise<{ backup: string | null } | undefined>;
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
    return fw === current ? "runtime current" : "the board has a different runtime than this studio (Install this studio's runtime replaces it, or the next upload does; if this page came from the browser cache, reload it first: a newer studio may be available)";
}

/** The button the UI shows for an action (nothing for "current" / "flash"). */
function offerOf(a: RuntimeAction): "install" | "replace" | undefined {
    return a === "install" || a === "replace" ? a : undefined;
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
        offerRuntime: kind === "usb" ? offerOf(runtimeAction(true, p.fw, deps.runtimeVersion)) : undefined,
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

/**
 * "Install runtime" / "Install this studio's runtime" of the Add device result (task 250): no flash, nothing erased, no program uploaded. The
 * tap that calls this must not await anything before it (the port may need the browser's chooser).
 */
export async function installRuntimeOnly(deviceId: string, deps: AddDeps, log: (line: string) => void): Promise<AddResult> {
    if (deps.busy()) return { status: "nothing", message: "Another connection is open: close it (or wait for the upload) and try again.", offerRuntime: "install" };
    let backup: string | null = null;
    try {
        backup = (await deps.installRuntime(deviceId, log))?.backup ?? null;
    } catch (e) {
        if (isChooserCancel(e)) return { status: "cancelled", message: "Nothing chosen. The runtime was not installed; nothing on the board was changed.", offerRuntime: "install" };
        const complete = (e as { complete?: boolean } | null)?.complete === true;
        return { status: "failed", offerRuntime: complete ? undefined : "install", message: installFailureText(e, deps.explain) };
    }
    const d = deps.store.get(deviceId);
    const name = d ? deps.store.displayName(d) : "the board";
    return { status: "updated", device: d || undefined, message: `Runtime installed on "${name}"; your files on the board were kept.${backup ? ` Your own main.py was saved as ${backup}.` : ""} Next: open or create a project and press Download.` };
}

/**
 * The message of a failed runtime install, worded by phase: before anything was written the board is unchanged; afterwards the
 * runtime is incomplete (VERSION is written last, so it is offered again) while the user's own files are kept.
 */
export function installFailureText(e: unknown, explain: (e: unknown) => string): string {
    const flags = (e as { writing?: boolean; complete?: boolean } | null) || {};
    const writing = flags.writing === true;
    const why = explain(e).replace(/[.\s]*$/, ".");                  // one full stop, whatever the explanation ends with
    if (flags.complete === true) return `The runtime is installed, but the board did not restart: ${why} Press Reset on the board (or unplug it and plug it in again).`;
    return writing
        ? `The runtime install was interrupted: ${why} The runtime on the board is incomplete, your own files are kept. Check the cable and press the button again to finish it.`
        : `The runtime was not installed: ${why} Nothing on the board was changed. Check the cable and press the button again.`;
}

/**
 * Puts a finished runtime install into the list: the entry gets the version that was just written. When the board info cannot be
 * read back, the id read before the install is used (only an install that was verified gets here); without any id nothing is recorded.
 */
export function recordInstalledRuntime(store: DeviceStore, o: { id: string; info: { id: string; board: string } | null; version: string; portKey: string | null }): void {
    const id = o.info?.id || o.id;
    if (!id) return;
    store.observe({ transport: "usb", id, boardTitle: o.info ? titleOfBoard(o.info.board) : undefined, fw: o.version, data: o.portKey ? { portKey: o.portKey } : undefined });
    if (o.portKey) store.learnUsbPort(o.portKey, id);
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
