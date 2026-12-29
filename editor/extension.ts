/// <reference path="../node_modules/pxt-core/localtypings/pxtarget.d.ts" />
/// <reference path="../node_modules/pxt-core/built/pxtcompiler.d.ts" />
/// <reference path="../node_modules/pxt-core/built/pxtlib.d.ts" />
/// <reference path="../node_modules/pxt-core/localtypings/pxteditor.d.ts" />
// extension.ts - editor extension of the ESPBlocks target.
//
// PXT calls pxt.editor.initExtensionsAsync once. We replace the Download button action (onDownloadButtonClick):
// convert the project to Python, check it, then upload it through a transport plugin (editor/transport): USB (Web
// Serial raw REPL), Bluetooth (docs/ble-upload.md) or radio through a stick (docs/espnow-upload.md) - or offer a ZIP
// when no Web Serial is available. It also adds the header buttons "Flash firmware", "Board" (hardware chooser),
// "Bluetooth" and "Radio".

import { PortReturn, PortWatch, countSameId, waitForPort } from "./usbserial/port-return";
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
import { addHeaderButton } from "./header-bar";
import { installProjectCards } from "./project-cards";
import { installGitStore } from "./gitstore/index";
import { BleError } from "./upload/protocol-link";
import { bleConfigJson, randomPin, randomSalt } from "./ble/protocol";
import { PinStore } from "./ble/pin-store";
import { BleHost, askPin, describeBleSupport, explainBleError, openBluetoothDialog } from "./ble/ble-ui";
import { boardHasBle, boardSupports } from "./transport/board-transports";
import { Connection, Env, TargetEntry, TransportUi, autoChoice, getTransport, listTransports } from "./transport/registry";
import { chooseTransport } from "./transport/chooser-ui";
import { chooseTarget } from "./transport/target-ui";
import { registerBuiltinTransports } from "./transport/index";
import { ProfileStore } from "./secure/profile";
import { hex } from "./secure/crypto";
import { StickManager } from "./espnow/stick";
import { SerialApi, currentNav, noSerialReason, serialApi as pickSerialApi } from "./usbserial/serial-api";
import { isGestureError, isPortError, offerOtherMethod, tapToChoose } from "./usbserial/method-ui";
import { RadioHost, openRadioDialog } from "./espnow/espnow-ui";
import { MqttSettingsStore } from "./mqtt/settings";
import { WifiHost, openWifiDialog } from "./mqtt/mqtt-ui";

/** USB vendor id of the WCH CH340/CH9102 USB-serial chips (iot:bit, Matrix-bit). */
const WCH_VENDOR_ID = 0x1A86;
/** USB vendor id of Espressif's native USB (ESP32-S2 of the Web-bit V2, ROM bootloader and MicroPython CDC). */
const ESPRESSIF_VENDOR_ID = 0x303A;
/** USB vendor ids of Silicon Labs (CP210x) and FTDI boards (desktop Web Serial only: no WebUSB driver for them). */
const SILABS_VENDOR_ID = 0x10C4;
const FTDI_VENDOR_ID = 0x0403;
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
/** The serial port of the USB connection (the radio stick setup remembers its identity). */
let usbPort: SerialPortLike | null = null;
/** The wireless connection (null = none). Console frames of the board arrive through it. */
let activeConn: Connection | null = null;
/** Log lines of a transport before its console panel exists (flushed into the panel when it opens). */
let pendingLog: string[] = [];
/** localStorage key of the Download connection preference (a transport id, "usb" | "ble" | "espnow"). */
const CONNECTION_KEY = "espblocks.connection";

/** The browser's localStorage or null when blocked. */
function storage(): Storage | null {
    try { return localStorage; } catch (e) { return null; }
}
const pins = new PinStore(storage());
const profile = new ProfileStore(storage());
const stick = new StickManager(serialApi, storage(), reportPortError);
const mqttSettings = new MqttSettingsStore(storage());

/** Readable name of the selected board for messages. */
function boardTitle(): string {
    const id = selectedBoard();
    return ({ iotbit: "iot:bit", matrixbit: "Matrix-bit", webbitv2: "Web-bit V2", foxbit: "Fox:bit" } as { [k: string]: string })[id] || id;
}

/** What the transport plugins look at: the board and the browser. */
function env(): Env {
    return { board: selectedBoard(), boardTitle: boardTitle(), nav: { ...currentNav(), bluetooth: (navigator as any).bluetooth, platform: navigator.platform }, storage: storage(), profile };
}

/** Whether Bluetooth upload can be offered for the selected board in this browser (with the reason when not). */
function bleSupport() {
    return describeBleSupport(boardHasBle(selectedBoard()), boardTitle(), navigator as any);
}

/** The remembered transport of the Download button. */
function connectionPref(): string | null {
    return storage()?.getItem(CONNECTION_KEY) || null;
}

/** Remembers (or forgets) the transport. */
function setConnectionPref(id: string | null): void {
    try { if (id) storage()?.setItem(CONNECTION_KEY, id); else storage()?.removeItem(CONNECTION_KEY); } catch (e) { /* ignore */ }
}

/** Returns the serial API of the browser or null. */
function serialApi(): SerialApi | null {
    return pickSerialApi(currentNav());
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
    const known = await api.getPorts();          // resolves at once: the click's user activation is still valid
    if (known.length === 1) return known[0];
    // no retry without filters: a cancelled chooser must not open a second one. CP210x / FTDI boards stay selectable
    // on desktop because their vendors are in the filter list.
    const filters = [WCH_VENDOR_ID, ESPRESSIF_VENDOR_ID, SILABS_VENDOR_ID, FTDI_VENDOR_ID].map(usbVendorId => ({ usbVendorId }));
    return api.requestPort({ filters });
}

/** Opens (or reuses) the connection and shows the console. */
async function connect(): Promise<SerialTransport> {
    if (restoring) await restoring;                 // the board is just coming back after its restart (see restoreUsb)
    if (transport) return transport;
    try {
        cancelRestore();                            // the user is choosing a port: a late restored one must not win
        usbPort = await choosePortWithGesture();
        usbIdCount = 1;
        await noteUsbPorts();                       // how many boards with these USB ids are plugged in now
        const t0 = new SerialTransport(usbPort);
        await t0.open();
        return finishConnect(t0);
    } catch (e) {
        reportPortError(e);
        throw e;
    }
}

/** Shows the way out of a wrong USB method guess after ANY failure to choose or open a port. */
function reportPortError(e: unknown): void {
    if (isPortError(e)) offerOtherMethod(String((e as Error).message || e));
}

/** Like choosePort(), but when the browser says the user activation expired (slow compile before it) asks for a fresh tap. */
async function choosePortWithGesture(): Promise<SerialPortLike> {
    try {
        return await choosePort();
    } catch (e) {
        if (!isGestureError(e)) throw e;
        return tapToChoose("The browser needs a fresh tap to show the list of USB devices.", choosePort);
    }
}

/** Second half of connect(): remembers the open transport and shows the console. */
function finishConnect(t: SerialTransport): SerialTransport {
    transport = t;
    t.onLost = () => void onUsbLost(t);
    consolePanel?.dispose();                        // a panel left over from a board that did not come back
    // the panel acts on the CURRENT transport: a board that restarted gets a new one (restoreUsb)
    consolePanel = new ConsolePanel({
        stop: () => void transport?.write(new Uint8Array([0x03, 0x03])),
        reset: () => void (transport?.hardReset ? transport.hardReset() : Promise.resolve()),
        disconnect: () => void disconnectUsb()
    });
    consolePanel.setStatus("Board console (connected)");
    return t;
}

/** How long the editor waits for a board to show up on USB again after its restart. */
const USB_RETURN_MS = 12000;
/** The running attempt to get the USB connection back (connect() waits for it), or null. */
let restoring: Promise<void> | null = null;
/** The wait of the running restoreUsb (cancel flag and highest same-id port count), or null. */
let restoreWatch: PortWatch | null = null;
/** Highest number of ports with the current USB port's ids seen since it was chosen (1 = the only such board). */
let usbIdCount = 1;
let watchingConnects = false;

/** Recounts the ports with the ids of the current USB port and remembers the highest number (also on browser connect events). */
async function noteUsbPorts(): Promise<void> {
    const api = serialApi();
    if (!api || !usbPort) return;
    const n = await countSameId(api, usbPort);
    usbIdCount = Math.max(usbIdCount, n);
    if (restoreWatch) restoreWatch.idCount = Math.max(restoreWatch.idCount, n);
    if (!watchingConnects && typeof (api as any).addEventListener === "function") {
        watchingConnects = true;
        (api as any).addEventListener("connect", (): void => { void noteUsbPorts(); });
    }
}

/** Stops a running wait for a restarted board; a port it opened meanwhile is closed by waitForPort. */
function cancelRestore(): void {
    if (restoreWatch) restoreWatch.cancelled = true;
}

/** The USB port died on its own (the ESP32-S2 re-enumerates when it restarts): get the same board back without a dialog. */
function onUsbLost(t: SerialTransport): void {
    if (transport !== t) return;                    // closed on purpose or already replaced
    transport = null;
    const mine: Promise<void> = restoreUsb().catch(() => {
        // an unexpected failure must not leave a rejected promise behind (connect() awaits it): ask for a port next time
        usbPort = null;
        consolePanel?.setStatus("Board console (USB device not found)");
    });
    restoring = mine.finally(() => { if (restoring === mine) restoring = null; });
}

/** Waits for the board's port to return (the old port object, or the only board with these USB ids) and reopens it. */
async function restoreUsb(): Promise<void> {
    const api = serialApi();
    const old = usbPort;
    if (!api || !old) { consolePanel?.setStatus("Board console (USB device lost)"); return; }
    const watch: PortWatch = { idCount: usbIdCount, cancelled: false };
    restoreWatch = watch;
    consolePanel?.setStatus("USB device restarting ...");
    let reopened: SerialTransport | null = null;
    try {
        watch.idCount = Math.max(watch.idCount, await countSameId(api, old));
        const r = await waitForPort(api, old, {
            watch, waitMs: USB_RETURN_MS, settleMs: 800,
            open: async p => {
                const t = new SerialTransport(p);
                try { await t.open(); } catch (e) { try { await p.close(); } catch (e2) { /* ignore */ } throw e; }
                reopened = t;
            },
            release: async (): Promise<void> => { const t = reopened as SerialTransport | null; reopened = null; if (t) await t.close(); }
        });
        finishRestore(r, reopened);
    } finally {
        if (restoreWatch === watch) restoreWatch = null;
    }
}

/** Applies the result of the wait: reattaches the console, or tells the user what to do. */
function finishRestore(r: PortReturn, reopened: SerialTransport | null): void {
    if (r.kind === "cancelled") return;             // Disconnect or another port was chosen: nothing to restore
    if (r.kind === "port" && reopened) {
        const t: SerialTransport = reopened;
        usbPort = r.port;
        transport = t;
        t.onLost = () => void onUsbLost(t);
        t.setDataHandler(d => consolePanel?.appendBytes(d));
        consolePanel?.setStatus("Board console (running)");
        return;
    }
    usbPort = null;                                 // the next Download asks which port to use
    consolePanel?.appendText(r.kind === "ambiguous"
        ? "The restarted board cannot be told apart from another board with the same USB id: click Download and choose the port.\n"
        : "The board did not show up on USB again. Check the cable, then click Download.\n");
    consolePanel?.setStatus("Board console (USB device not found)");
}

/** Closes the USB connection and removes the console. */
async function disconnectUsb(): Promise<void> {
    cancelRestore();                                // a board that is still coming back must not be reopened behind our back
    if (restoring) await restoring;
    const t = transport;
    transport = null;
    consolePanel?.dispose();
    consolePanel = null;
    if (t) await t.close();
}

/** Closes whatever connection is open (USB console or wireless link). */
async function disconnectAll(): Promise<void> {
    cancelRestore();
    if (activeConn) {
        const c = activeConn;
        activeConn = null;
        consolePanel?.dispose();
        consolePanel = null;
        await c.close();
    } else {
        await disconnectUsb();
    }
}

/** Runs `work` in one raw REPL session over USB, restarts the board afterwards and returns to the console. */
async function usbSession(title: string, work: (up: Uploader, board: string) => Promise<void>): Promise<void> {
    const t = await connect();
    consolePanel!.appendText(`--- ${title} ---\n`);
    const repl = new RawRepl(t);
    const up = new Uploader(repl, uploadRoot(), m => consolePanel!.appendText(m + "\n"));
    await up.session(() => work(up, selectedBoard()));
    repl.detach();
    t.setDataHandler(d => consolePanel?.appendBytes(d));
    await repl.softReset();                                      // boot.py reads the switch files again
    consolePanel!.setStatus("Board console (running)");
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
    const ble = enable ? await newBleConfig(board) : null;
    await usbSession(enable ? "enable Bluetooth upload" : "disable Bluetooth upload", async up => {
        if (ble) {
            await up.installRuntime(RUNTIME_BUNDLE);
            await up.installBootstrap(board);
            await up.installBleConfig(ble.json);
        } else {
            await up.removeBleConfig();
        }
    });
    if (ble) pins.setPending(ble.pin); else pins.clear();
    return ble ? ble.pin : "";
}

/** What the Bluetooth dialog may ask of the editor. */
const bleHost: BleHost = {
    support: bleSupport,
    enableOverUsb: () => setBleOverUsb(true),
    disableOverUsb: async () => { await setBleOverUsb(false); },
    connectionPref: () => { const p = connectionPref(); return p === "ble" || p === "usb" ? p : null; },
    setConnectionPref: (mode: "usb" | "ble" | null) => setConnectionPref(mode),
    forgetPins: () => pins.clear()
};

/** What the radio dialog may ask of the editor. */
const radioHost: RadioHost = {
    profile,
    boardProblem: () => boardSupports(selectedBoard(), "espnow") ? "" : `The ${boardTitle()} cannot use ESP-NOW.`,
    async enableOnBoard(name: string): Promise<void> {
        const master = await profile.master();
        if (!master) throw new BleError("Create an access code first.");
        const json = JSON.stringify({ enabled: true, board: selectedBoard(), name, key: hex(master), rfchan: 1 });
        await usbSession("enable radio upload", async (up, board) => {
            await up.removeBridgeConfig();                      // a board is a stick OR a target, never both
            await up.installRuntime(RUNTIME_BUNDLE);
            await up.installBootstrap(board);
            await up.installEspnowConfig(json);
        });
    },
    async disableOnBoard(): Promise<void> {
        await usbSession("disable radio upload", up => up.removeEspnowConfig());
    },
    async setupStick(): Promise<void> {
        await usbSession("set up radio stick", async (up, board) => {
            await up.removeEspnowConfig();                      // the stick holds no key
            await up.installRuntime(RUNTIME_BUNDLE);
            await up.installBootstrap(board);
            await up.installBridgeConfig(JSON.stringify({ enabled: true, rfchan: 1 }));
        });
        if (usbPort) stick.remember(usbPort);
        await disconnectUsb();                                   // the board now speaks the stick protocol, not the REPL
    },
    async disableStick(): Promise<void> {
        await stick.close();                                     // the editor must not hold the port
        await usbSession("leave radio stick role", up => up.removeBridgeConfig());   // the raw REPL entry ends the stick role (3 x Ctrl-C)
        stick.forget();
    },
    connectionPref,
    setConnectionPref
};

/** What the WiFi (MQTT) dialog may ask of the editor. */
const wifiHost: WifiHost = {
    profile,
    settings: mqttSettings,
    boardProblem: () => boardSupports(selectedBoard(), "mqtt") ? "" : `The ${boardTitle()} cannot upload over MQTT.`,
    async enableOnBoard(name, ssid, password, s): Promise<void> {
        const master = await profile.master();
        if (!master) throw new BleError("Create an access code first (Radio dialog).");
        const json = JSON.stringify({ enabled: true, board: selectedBoard(), name, ssid, password, host: s.boardHost, port: s.boardPort,
            user: s.user, pass: s.password, root: s.root, channel: s.channel, key: hex(master) });
        await usbSession("enable WiFi upload", async (up, board) => {
            await up.removeBridgeConfig();                      // a stick never carries a WiFi password
            await up.installRuntime(RUNTIME_BUNDLE);
            await up.installBootstrap(board);
            await up.installMqttConfig(json);
        });
    },
    async disableOnBoard(): Promise<void> {
        await usbSession("disable WiFi upload", up => up.removeMqttConfig());
    },
    connectionPref,
    setConnectionPref
};

/** What the flasher dialog may ask of the editor. */
const flasherHost: FlasherHost = {
    choosePort, disconnect: disconnectAll, installRuntime: installRuntimeNow, boardHasBle: () => boardHasBle(selectedBoard()), openBluetooth: () => openBluetoothDialog(bleHost)
};

/** Adds a button to the header bar (editor/header-bar.ts places it; it never covers PXT's own controls). */
function installHeaderButton(id: string, text: string, title: string, color: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.id = id;
    b.textContent = text;
    b.title = title;
    b.style.background = color;
    b.addEventListener("click", onClick);
    addHeaderButton(b);
    return b;
}

/** Larger touch targets for the buttons inside the editor's own dialogs on touch screens (tablets). */
function installTouchStyles(): void {
    const style = document.createElement("style");
    style.textContent = "@media (pointer: coarse) { body > div[id^='esp-'] button, body > div[id^='esp-'] select, body > div[id^='esp-'] input[type=text] { min-height: 40px; } }";
    document.head.appendChild(style);
}

// ---- wireless download ------------------------------------------------------------------------------------------------

/** Services the transport plugins use: log into the console, status line, boards list, PIN dialog. */
const transportUi: TransportUi = {
    log: m => { if (consolePanel) consolePanel.appendText(m + "\n"); else pendingLog.push(m); },
    status: t => consolePanel?.setStatus(t),
    async pickTarget(title: string, entries: TargetEntry[], note?: string) { return chooseTarget(title, entries, note); },
    askPin: (name, wrong) => askPin(name, wrong)
};

/** Creates the console panel of a wireless connection (stop / reset / disconnect go over the link). */
function openWirelessConsole(conn: Connection): ConsolePanel {
    consolePanel?.dispose();
    const panel = new ConsolePanel({
        stop: () => void conn.stopProgram(),
        reset: () => void conn.resetBoard().catch(e => consolePanel?.appendText("ERROR: " + explainBleError(e) + "\n")),
        disconnect: () => void disconnectAll()
    });
    panel.setStatus(conn.label);
    consolePanel = panel;
    pendingLog.forEach(m => panel.appendText(m + "\n"));
    pendingLog = [];
    conn.attachConsole({
        data: d => consolePanel?.appendBytes(d),
        lost: () => consolePanel?.setStatus(`${conn.label}: connection lost`),
        status: t => consolePanel?.setStatus(t)
    });
    return panel;
}

/** Opens a wireless connection: discovers boards when the transport does, lets the user pick one. */
async function openWireless(id: string): Promise<Connection> {
    const plugin = getTransport(id)!;
    let target: TargetEntry | null = null;
    if (plugin.discover) {
        const found = await plugin.discover(env(), transportUi);
        if (found.entries.length === 0) throw new BleError(`No board answered. Is it powered, in range and enabled for radio upload with this browser's access code?${found.note ? " " + found.note : ""}`);
        target = found.entries.length === 1 ? found.entries[0] : await chooseTarget("Which board?", found.entries, found.note);
        if (!target) throw new BleError("Cancelled: no board chosen.");
    }
    return plugin.open(env(), target, transportUi);
}

/** Uploads over a wireless transport: connect, runtime when needed, program, restart, console. */
async function uploadWireless(id: string, python: string, opts: pxt.editor.ExtensionOptions): Promise<void> {
    const plugin = getTransport(id)!;
    let conn = activeConn && activeConn.alive() && activeConn.id === id ? activeConn : null;
    if (!conn) {
        await disconnectAll();
        conn = await openWireless(id);
        activeConn = conn;
    }
    const panel = openWirelessConsole(conn);
    panel.setStatus(`Uploading over ${plugin.label} ...`);
    panel.appendText(`--- upload over ${plugin.label} to ${conn.label.replace(/^[^:]*: /, "")} ---\n`);
    await new Uploader(conn.store, conn.uploadRoot, m => panel.appendText(m + "\n")).upload(python, selectedBoard(), RUNTIME_BUNDLE);
    panel.appendText("Program sent. The board restarts ...\n");
    try {
        await conn.afterUpload();
        notify(opts, `Program uploaded over ${plugin.label}.`);
    } catch (e) {
        panel.setStatus(`${plugin.label}: uploaded, console not reconnected`);
        notify(opts, `Program uploaded over ${plugin.label}, but the console could not reconnect: ${explainBleError(e)}`);
    }
}

/** Uploads over the USB cable (raw REPL), like the Download button always did. */
async function uploadUsb(python: string, opts: pxt.editor.ExtensionOptions): Promise<void> {
    const conn = await getTransport("usb")!.open(env(), null, transportUi);
    consolePanel!.setStatus("Uploading ...");
    consolePanel!.appendText("--- upload ---\n");
    await new Uploader(conn.store, conn.uploadRoot, m => consolePanel!.appendText(m + "\n")).upload(python, selectedBoard(), RUNTIME_BUNDLE);
    await conn.afterUpload();
    notify(opts, "Program uploaded.");
}

/** Decides the transport of this Download (id); null = cancelled. */
async function pickTransport(): Promise<string | null> {
    if (transport) return "usb";                                  // a USB console is open: keep using it
    if (activeConn && activeConn.alive()) return activeConn.id;
    const list = listTransports(env());
    const auto = autoChoice(list, connectionPref());
    if (auto) return auto.id;
    const answer = await chooseTransport(list, id => id === "ble" ? openBluetoothDialog(bleHost) : id === "mqtt" ? openWifiDialog(wifiHost) : openRadioDialog(radioHost));
    if (!answer) return null;
    if (answer.remember) setConnectionPref(answer.id);
    return answer.id;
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
    let id: string | null = null;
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
        id = await pickTransport();
        if (id === null) return;
        if (id !== "usb") {
            const a = listTransports(env()).find(e => e.plugin.id === id)!.availability;
            if (a.state === "unavailable") {
                notify(opts, `${getTransport(id)!.label} upload is not available: ${a.reason}`);
                return;
            }
            await uploadWireless(id, python, opts);
            return;
        }
        if (!serialApi()) {
            downloadBytes("espblocks-program.zip", buildFallbackZip(python, selectedBoard(), RUNTIME_BUNDLE));
            notify(opts, noSerialReason(currentNav()) + " Downloaded a ZIP with the program and instructions." +
                (boardHasBle(selectedBoard()) && !(navigator as any).bluetooth ? " " + bleSupport().reason : ""));
            return;
        }
        await uploadUsb(python, opts);
    } catch (e) {
        const wireless = id !== null && id !== "usb";
        notify(opts, "Upload failed: " + (wireless ? explainBleError(e) : (e && (e as Error).message || e)) +
            (wireless ? "" : ". A new board needs MicroPython first: use the Flash firmware button."));
        consolePanel?.appendText("ERROR: " + e + "\n");
    } finally {
        busy = false;
    }
}

pxt.editor.initExtensionsAsync = function (opts: pxt.editor.ExtensionOptions): Promise<pxt.editor.ExtensionResult> {
    pxt.debug("loading ESPBlocks target extensions...");
    installBoardMemory();
    registerBuiltinTransports({
        usb: {
            connect, uploadRoot,
            consoleSink: () => ({ data: d => consolePanel?.appendBytes(d), lost: () => { }, status: t => consolePanel?.setStatus(t) }),
            disconnect: disconnectUsb
        },
        ble: { pins },
        espnow: { profile, stick },
        mqtt: { profile, settings: mqttSettings }
    });
    installTouchStyles();
    installFlasherButton(flasherHost);
    installBoardButton(opts.projectView as unknown as { showChooseHwDialog(skipDownload?: boolean): void });
    installProjectCards(opts.projectView);   // rename / delete buttons on the home page project cards
    try {
        installGitStore(opts.projectView as any, (id, text, title, color, onClick) => { installHeaderButton(id, text, title, color, onClick); });   // store projects in a GitHub repository
    } catch (e) {
        // the storage feature must never take the rest of the studio down (the message never contains stored values)
        console.warn("Repository storage is off: " + ((e && (e as Error).name) || "error"));
    }
    installHeaderButton("esp-ble-button", "Bluetooth", "Upload programs over Bluetooth (set up once over USB)", "#6a3d9a", () => openBluetoothDialog(bleHost));
    installHeaderButton("esp-radio-button", "Radio", "Upload programs over ESP-NOW through a radio stick (set up once over USB)", "#2e7d32", () => openRadioDialog(radioHost));
    installHeaderButton("esp-wifi-button", "WiFi", "Upload programs over WiFi through an MQTT broker (set up once over USB)", "#00796b", () => openWifiDialog(wifiHost));
    (window as any).__espExt = { downloadFlow: () => downloadFlow(opts), disconnect: () => disconnectAll(), projectView: opts.projectView };   // test hook
    return Promise.resolve({
        onDownloadButtonClick: () => downloadFlow(opts)
    });
};
