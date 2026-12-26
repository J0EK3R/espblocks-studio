/// <reference path="../node_modules/pxt-core/localtypings/pxtarget.d.ts" />
/// <reference path="../node_modules/pxt-core/built/pxtcompiler.d.ts" />
/// <reference path="../node_modules/pxt-core/built/pxtlib.d.ts" />
/// <reference path="../node_modules/pxt-core/localtypings/pxteditor.d.ts" />
// extension.ts - editor extension of the ESPBlocks target.
//
// PXT calls pxt.editor.initExtensionsAsync once. We replace the Download button action
// (onDownloadButtonClick): convert the project to Python, check it, then upload it over
// Web Serial (raw REPL) - or, when Bluetooth upload was set up, over Web Bluetooth (docs/ble-upload.md) - or offer a
// ZIP when neither is available. It also adds the header buttons "Flash firmware", "Board" (hardware chooser) and "Bluetooth".

import { RUNTIME_BUNDLE } from "./runtime-bundle.generated";
import { RawRepl } from "./webserial/rawrepl";
import { Uploader } from "./webserial/uploader";
import { SerialTransport, SerialPortLike } from "./webserial/transport";
import { lintPython } from "./webserial/lint";
import { ConsolePanel } from "./console";
import { tsToPython } from "./pyconvert";
import { buildFallbackZip, downloadBytes } from "./fallback";
import { installFlasherButton, FlasherHost } from "./flasher/flasher-ui";
import { installBoardButton } from "./board-button";
import { BleLink, BleError, BluetoothDeviceLike, BluetoothLike, requestBoard } from "./ble/bletransport";
import { BleFileStore, authenticate } from "./ble/blestore";
import { T, bleConfigJson, randomPin, randomSalt } from "./ble/protocol";
import { PinStore } from "./ble/pin-store";
import { BleHost, askPin, chooseConnection, describeBleSupport, explainBleError, openBluetoothDialog } from "./ble/ble-ui";
import { boardHasBle } from "./board-ble";

/** USB vendor id of the WCH CH340/CH9102 USB-serial chips (iot:bit, Matrix-bit). */
const WCH_VENDOR_ID = 0x1A86;
/** USB vendor id of Espressif's native USB (ESP32-S2 of the Web-bit V2, ROM bootloader and MicroPython CDC). */
const ESPRESSIF_VENDOR_ID = 0x303A;
const DEFAULT_BOARD = "iotbit";
/** localStorage key that remembers the board chosen in the hardware dialog. */
const BOARD_STORAGE_KEY = "espblocks.board";

/** Returns the board id saved by an earlier session if it is still a known board, else the default. */
function savedBoard(): string {
    let id: string | null = null;
    try { id = localStorage.getItem(BOARD_STORAGE_KEY); } catch (e) { /* storage may be blocked */ }
    const known = pxt.getHwVariants().some(c => c.name === "hw---" + id);
    return id && known ? id : DEFAULT_BOARD;
}

/**
 * Selects the saved board and remembers every later choice. PXT's hardware dialog only calls
 * pxt.setHwVariant, so that function is wrapped (the projects' "hw" dependency follows pxt.hwVariant).
 */
function installBoardMemory(): void {
    if (!pxt.hwVariant) pxt.setHwVariant(savedBoard());
    const original = pxt.setHwVariant;
    pxt.setHwVariant = (variant: string, name?: string) => {
        original(variant, name);
        try { if (pxt.hwVariant) localStorage.setItem(BOARD_STORAGE_KEY, pxt.hwVariant); } catch (e) { /* ignore */ }
    };
}

/** The part of the project view API we call (not all of it is in the public typings). */
interface ProjectViewLike {
    editor: { saveToTypeScriptAsync(): Promise<string> };
    editorFile: { content: string };
    isPythonActive(): boolean;
    isBlocksActive(): boolean;
    saveFileAsync(): Promise<void>;
    saveCurrentSourceAsync(): Promise<void>;
}

let transport: SerialTransport | null = null;
let consolePanel: ConsolePanel | null = null;
let busy = false;
/** The Bluetooth connection (null = none). Console frames of the board arrive through it. */
let bleLink: BleLink | null = null;
/** localStorage key of the Download connection preference ("usb" | "ble"). */
const CONNECTION_KEY = "espblocks.connection";

/** The browser's localStorage or null when blocked. */
function storage(): Storage | null {
    try { return localStorage; } catch (e) { return null; }
}
const pins = new PinStore(storage());

/** Web Bluetooth API of the browser or null. */
function bluetoothApi(): BluetoothLike | null {
    return (navigator as any).bluetooth || null;
}

/** Readable name of the selected board for messages. */
function boardTitle(): string {
    const id = selectedBoard();
    return ({ iotbit: "iot:bit", matrixbit: "Matrix-bit", webbitv2: "Web-bit V2" } as { [k: string]: string })[id] || id;
}

/** Whether Bluetooth upload can be offered for the selected board in this browser (with the reason when not). */
function bleSupport() {
    return describeBleSupport(boardHasBle(selectedBoard()), boardTitle(), navigator as any);
}

/** The remembered connection mode of the Download button. */
function connectionPref(): "usb" | "ble" | null {
    const v = storage()?.getItem(CONNECTION_KEY);
    return v === "usb" || v === "ble" ? v : null;
}

/** Remembers (or forgets) the connection mode. */
function setConnectionPref(mode: "usb" | "ble" | null): void {
    try { if (mode) storage()?.setItem(CONNECTION_KEY, mode); else storage()?.removeItem(CONNECTION_KEY); } catch (e) { /* ignore */ }
}

/** Returns the serial API of the browser or null. */
function serialApi(): { getPorts(): Promise<SerialPortLike[]>; requestPort(o?: any): Promise<SerialPortLike> } | null {
    return (navigator as any).serial || null;
}

/** Directory prefix for the uploaded files: always "" on a real board (tests redirect it). */
function uploadRoot(): string {
    return (window as any).__espUploadRoot || "";
}

/** Name of the selected board variant (defaults to the iot:bit). */
function selectedBoard(): string {
    return pxt.hwVariant || DEFAULT_BOARD;
}

/** Returns the Python text of the current project (what the Python tab shows). */
async function currentPython(pv: ProjectViewLike): Promise<{ python?: string; errors: string[] }> {
    await pv.saveFileAsync();
    if (pv.isPythonActive()) {
        await pv.saveCurrentSourceAsync();
        return { python: pv.editorFile.content, errors: [] };
    }
    // blocks are decompiled to TypeScript by the editor; the JavaScript editor already holds it
    let ts: string;
    if (pv.isBlocksActive()) {
        ts = await pv.editor.saveToTypeScriptAsync();
    } else {
        await pv.saveCurrentSourceAsync();
        ts = pv.editorFile.content;
    }
    return tsToPython(ts || "");
}

/** Lets the user pick the port (remembered ports are reused without a dialog). */
async function choosePort(): Promise<SerialPortLike> {
    const api = serialApi()!;
    const known = await api.getPorts();
    if (known.length === 1) return known[0];
    return api.requestPort({ filters: [{ usbVendorId: WCH_VENDOR_ID }, { usbVendorId: ESPRESSIF_VENDOR_ID }] }).catch(() => api.requestPort());
}

/** Opens (or reuses) the connection and shows the console. */
async function connect(): Promise<SerialTransport> {
    if (transport) return transport;
    const t = new SerialTransport(await choosePort());
    await t.open();
    transport = t;
    consolePanel = new ConsolePanel({
        stop: () => void t.write(new Uint8Array([0x03, 0x03])),
        reset: () => void (t.hardReset ? t.hardReset() : Promise.resolve()),
        disconnect: () => void disconnect()
    });
    consolePanel.setStatus("Board console (connected)");
    return t;
}

/** Closes the connection and removes the console. */
async function disconnect(): Promise<void> {
    const t = transport;
    transport = null;
    consolePanel?.dispose();
    consolePanel = null;
    if (t) await t.close();
}

/**
 * Installs the runtime and a small hello program on a freshly flashed board (used by the flasher dialog).
 * Shares the connection code with the Download button. With `enableBle` the Bluetooth switch file is
 * written in the same session and the new PIN is returned.
 */
async function installRuntimeNow(opts: { enableBle?: boolean } = {}): Promise<{ blePin?: string }> {
    const t = await connect();
    consolePanel!.appendText("--- install runtime ---\n");
    const repl = new RawRepl(t);
    const board = selectedBoard();
    const ble = opts.enableBle && boardHasBle(board) ? await newBleConfig(board) : null;
    await new Uploader(repl, uploadRoot(), m => consolePanel!.appendText(m + "\n"))
        .upload('basic.show_string("Hello")\n', board, RUNTIME_BUNDLE, ble ? ble.json : undefined);
    repl.detach();
    t.setDataHandler(d => consolePanel?.appendBytes(d));
    await repl.softReset();
    consolePanel!.setStatus("Board console (running)");
    if (ble) { pins.setPending(ble.pin); setConnectionPref("ble"); }
    return ble ? { blePin: ble.pin } : {};
}

/** Generates PIN, salt and the /ble.json text for a board. */
async function newBleConfig(board: string): Promise<{ pin: string; json: string }> {
    const pin = randomPin();
    return { pin, json: await bleConfigJson(board, randomSalt(), pin) };
}

/**
 * Over USB: installs the runtime (it contains the Bluetooth code), makes sure the board boots it, and switches
 * Bluetooth upload on (or off). Restarts the board so the change takes effect. Returns the new PIN when enabling.
 */
async function setBleOverUsb(enable: boolean): Promise<string> {
    const board = selectedBoard();
    if (enable && !boardHasBle(board)) throw new BleError(bleSupport().reason);
    const t = await connect();
    consolePanel!.appendText(enable ? "--- enable Bluetooth upload ---\n" : "--- disable Bluetooth upload ---\n");
    const repl = new RawRepl(t);
    const up = new Uploader(repl, uploadRoot(), m => consolePanel!.appendText(m + "\n"));
    const ble = enable ? await newBleConfig(board) : null;
    await up.session(async () => {
        if (ble) {
            await up.installRuntime(RUNTIME_BUNDLE);
            await up.installBootstrap(board);
            await up.installBleConfig(ble.json);
        } else {
            await up.removeBleConfig();
        }
    });
    repl.detach();
    t.setDataHandler(d => consolePanel?.appendBytes(d));
    await repl.softReset();                                      // boot.py reads /ble.json again
    consolePanel!.setStatus("Board console (running)");
    if (ble) pins.setPending(ble.pin); else pins.clear();
    return ble ? ble.pin : "";
}

/** What the Bluetooth dialog may ask of the editor. */
const bleHost: BleHost = {
    support: bleSupport,
    enableOverUsb: () => setBleOverUsb(true),
    disableOverUsb: async () => { await setBleOverUsb(false); },
    connectionPref,
    setConnectionPref,
    forgetPins: () => pins.clear()
};

/** What the flasher dialog may ask of the editor. */
const flasherHost: FlasherHost = {
    choosePort, disconnect, installRuntime: installRuntimeNow, boardHasBle: () => boardHasBle(selectedBoard()), openBluetooth: () => openBluetoothDialog(bleHost)
};

/** Adds the header button that opens the Bluetooth dialog (next to the board button). */
function installBleButton(): HTMLButtonElement {
    const b = document.createElement("button");
    b.id = "esp-ble-button";
    b.textContent = "Bluetooth";
    b.title = "Upload programs over Bluetooth (set up once over USB)";
    b.style.cssText = "position:fixed;left:490px;top:14px;z-index:1000;padding:6px 10px;border-radius:4px;border:0;" +
        "background:#6a3d9a;color:#fff;font:bold 12px sans-serif;cursor:pointer";
    b.addEventListener("click", () => openBluetoothDialog(bleHost));
    document.body.appendChild(b);
    return b;
}

// ---- Bluetooth download -----------------------------------------------------------------------------------------------

/** Creates the console panel for a Bluetooth session (stop / reset / disconnect go over the link). */
function openBleConsole(link: BleLink): ConsolePanel {
    consolePanel?.dispose();
    const panel = new ConsolePanel({
        stop: () => void link.send(T.STOP).catch(() => { }),
        reset: () => void resetBleBoard(link),
        disconnect: () => void disconnectBle()
    });
    panel.setStatus("Bluetooth: " + link.name);
    consolePanel = panel;
    link.onConsole = d => consolePanel?.appendBytes(d);
    link.onDisconnect = () => consolePanel?.setStatus("Bluetooth: connection lost (" + link.name + ")");
    return panel;
}

/** Closes the Bluetooth connection and removes the console. */
async function disconnectBle(): Promise<void> {
    const l = bleLink;
    bleLink = null;
    consolePanel?.dispose();
    consolePanel = null;
    l?.disconnect();
}

/** PIN provider: the saved PIN is tried by the caller; this asks the user. */
const pinPrompt = (name: string, wrong: boolean) => askPin(name, wrong);

/** Re-opens the link after the board restarted and signs in again, so that program output reaches the console. */
async function reconnectBle(link: BleLink): Promise<void> {
    consolePanel?.setStatus("Bluetooth: board restarting ...");
    await link.reconnect(15000);
    const pin = await authenticate(link, pinPrompt, pins.get(link.name));
    pins.set(link.name, pin);
    consolePanel?.setStatus("Bluetooth: " + link.name + " (running)");
}

/** Console "Reset" button over Bluetooth: FINISH restarts the board, then the link comes back. */
async function resetBleBoard(link: BleLink): Promise<void> {
    try {
        await link.request(T.FINISH, new Uint8Array(0), "restarting the board");
        await link.waitForDisconnect(5000);
        await reconnectBle(link);
    } catch (e) {
        consolePanel?.appendText("ERROR: " + explainBleError(e) + "\n");
    }
}

/** Connects (choosing the board when needed) and returns an open link. */
async function ensureBleLink(bt: BluetoothLike): Promise<BleLink> {
    if (bleLink && bleLink.connected) return bleLink;
    let device: BluetoothDeviceLike;
    if (bleLink) device = bleLink.device;                       // same board: no chooser again
    else device = await requestBoard(bt);
    const link = bleLink || new BleLink(device);
    await link.connect();
    bleLink = link;
    return link;
}

/** Uploads over Bluetooth: connect, PIN, runtime when needed, program, restart, console. */
async function uploadOverBle(python: string, opts: pxt.editor.ExtensionOptions): Promise<void> {
    const bt = bluetoothApi()!;
    const link = await ensureBleLink(bt);
    const panel = openBleConsole(link);
    panel.setStatus("Uploading over Bluetooth ...");
    panel.appendText("--- upload over Bluetooth to " + link.name + " ---\n");
    const store = new BleFileStore(link, pinPrompt, pins.get(link.name));
    store.onProgress = m => panel.appendText(m + "\n");
    await new Uploader(store, "", m => panel.appendText(m + "\n")).upload(python, selectedBoard(), RUNTIME_BUNDLE);
    if (store.acceptedPin) pins.set(link.name, store.acceptedPin);
    panel.appendText("Program sent. The board restarts ...\n");
    try {
        await reconnectBle(link);
        notify(opts, "Program uploaded over Bluetooth.");
    } catch (e) {
        panel.setStatus("Bluetooth: uploaded, console not reconnected");
        notify(opts, "Program uploaded over Bluetooth, but the console could not reconnect: " + explainBleError(e));
    }
}

/** Decides USB or Bluetooth for this Download; null = cancelled. */
async function pickConnection(): Promise<"usb" | "ble" | null> {
    if (transport) return "usb";                                  // a USB console is open: keep using it
    if (bleLink && bleLink.connected) return "ble";
    const support = bleSupport();
    const pref = connectionPref();
    if (pref === "ble") return "ble";
    if (pref === "usb" || !pins.hasAny()) return "usb";           // Bluetooth was never set up: behave exactly as before
    if (!serialApi()) return "ble";
    const answer = await chooseConnection({ ble: support, serialOk: true });
    if (!answer) return null;
    if (answer.remember) setConnectionPref(answer.mode);
    return answer.mode;
}

/** Shows a notification and records it for the tests (window.__espNotices). */
function notify(opts: pxt.editor.ExtensionOptions, text: string): void {
    const w = window as any;
    (w.__espNotices = w.__espNotices || []).push(text);
    opts.showNotification(text);
}

/** The Download button. */
async function downloadFlow(opts: pxt.editor.ExtensionOptions): Promise<void> {
    if (busy) return;
    busy = true;
    const pv = opts.projectView as unknown as ProjectViewLike;
    try {
        const { python, errors } = await currentPython(pv);
        if (python === undefined) {
            notify(opts, "Cannot convert the program to Python: " + errors.join("; "));
            return;
        }
        const issues = lintPython(python);
        if (issues.length) {
            notify(opts, "Not supported on the board yet: " + issues.map(i => `line ${i.line}: ${i.message}`).join("; "));
            return;
        }
        const mode = await pickConnection();
        if (mode === null) return;
        if (mode === "ble") {
            if (!bleSupport().ok || !bluetoothApi()) {
                notify(opts, "Bluetooth upload is not available: " + bleSupport().reason);
                return;
            }
            await uploadOverBle(python, opts);
            return;
        }
        if (!serialApi()) {
            downloadBytes("espblocks-program.zip", buildFallbackZip(python, selectedBoard(), RUNTIME_BUNDLE));
            notify(opts, "This browser has no Web Serial: downloaded a ZIP with the program and instructions." +
                (boardHasBle(selectedBoard()) && !bluetoothApi() ? " " + bleSupport().reason : ""));
            return;
        }
        const t = await connect();
        consolePanel!.setStatus("Uploading ...");
        consolePanel!.appendText("--- upload ---\n");
        const repl = new RawRepl(t);
        await new Uploader(repl, uploadRoot(), m => consolePanel!.appendText(m + "\n")).upload(python, selectedBoard(), RUNTIME_BUNDLE);
        repl.detach();
        t.setDataHandler(d => consolePanel?.appendBytes(d));       // console takes over the stream
        await repl.softReset();                                      // runs main.py -> the program
        consolePanel!.setStatus("Board console (running)");
        notify(opts, "Program uploaded.");
    } catch (e) {
        const viaBle = !transport && (bleLink !== null || connectionPref() === "ble");
        notify(opts, "Upload failed: " + (viaBle ? explainBleError(e) : (e && (e as Error).message || e)) +
            (viaBle ? "" : ". A new board needs MicroPython first: use the Flash firmware button."));
        consolePanel?.appendText("ERROR: " + e + "\n");
    } finally {
        busy = false;
    }
}

pxt.editor.initExtensionsAsync = function (opts: pxt.editor.ExtensionOptions): Promise<pxt.editor.ExtensionResult> {
    pxt.debug("loading ESPBlocks target extensions...");
    installBoardMemory();
    installFlasherButton(flasherHost);
    installBoardButton(opts.projectView as unknown as { showChooseHwDialog(skipDownload?: boolean): void });
    installBleButton();
    (window as any).__espExt = { downloadFlow: () => downloadFlow(opts), disconnect: () => bleLink ? disconnectBle() : disconnect(), projectView: opts.projectView };   // test hook
    return Promise.resolve({
        onDownloadButtonClick: () => downloadFlow(opts)
    });
};
