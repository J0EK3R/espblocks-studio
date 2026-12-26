/// <reference path="../node_modules/pxt-core/localtypings/pxtarget.d.ts" />
/// <reference path="../node_modules/pxt-core/built/pxtcompiler.d.ts" />
/// <reference path="../node_modules/pxt-core/built/pxtlib.d.ts" />
/// <reference path="../node_modules/pxt-core/localtypings/pxteditor.d.ts" />
// extension.ts - editor extension of the ESPBlocks target.
//
// PXT calls pxt.editor.initExtensionsAsync once. We replace the Download button action
// (onDownloadButtonClick): convert the project to Python, check it, then upload it over
// Web Serial (raw REPL) - or offer a ZIP when Web Serial is unavailable. It also adds the header buttons
// "Flash firmware" and "Board" (hardware chooser).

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
 * Shares the connection code with the Download button.
 */
async function installRuntimeNow(): Promise<void> {
    const t = await connect();
    consolePanel!.appendText("--- install runtime ---\n");
    const repl = new RawRepl(t);
    await new Uploader(repl, uploadRoot(), m => consolePanel!.appendText(m + "\n")).upload('basic.show_string("Hello")\n', selectedBoard(), RUNTIME_BUNDLE);
    repl.detach();
    t.setDataHandler(d => consolePanel?.appendBytes(d));
    await repl.softReset();
    consolePanel!.setStatus("Board console (running)");
}

/** What the flasher dialog may ask of the editor. */
const flasherHost: FlasherHost = { choosePort, disconnect, installRuntime: installRuntimeNow };

/** The Download button. */
async function downloadFlow(opts: pxt.editor.ExtensionOptions): Promise<void> {
    if (busy) return;
    busy = true;
    const pv = opts.projectView as unknown as ProjectViewLike;
    try {
        const { python, errors } = await currentPython(pv);
        if (python === undefined) {
            opts.showNotification("Cannot convert the program to Python: " + errors.join("; "));
            return;
        }
        const issues = lintPython(python);
        if (issues.length) {
            opts.showNotification("Not supported on the board yet: " + issues.map(i => `line ${i.line}: ${i.message}`).join("; "));
            return;
        }
        if (!serialApi()) {
            downloadBytes("espblocks-program.zip", buildFallbackZip(python, selectedBoard(), RUNTIME_BUNDLE));
            opts.showNotification("This browser has no Web Serial: downloaded a ZIP with the program and instructions.");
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
        opts.showNotification("Program uploaded.");
    } catch (e) {
        opts.showNotification("Upload failed: " + (e && (e as Error).message || e) +
            ". A new board needs MicroPython first: use the Flash firmware button.");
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
    (window as any).__espExt = { downloadFlow: () => downloadFlow(opts), disconnect, projectView: opts.projectView };   // test hook
    return Promise.resolve({
        onDownloadButtonClick: () => downloadFlow(opts)
    });
};
