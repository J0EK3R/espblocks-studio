// flasher-ui.ts - the "Flash firmware" dialog (plain DOM, no framework) around runFlash().
//
// Flow: the user reads the notes, optionally ticks "backup first", picks the bundled or a local firmware,
// presses "Connect and flash" (the click is the user gesture Web Serial needs), watches the progress and
// can then install the ESPBlocks runtime with one more click.

import { addHeaderButton } from "../header-bar";
import { FIRMWARE_PINS } from "../firmware-pin.generated";
import { downloadBytes } from "../fallback";
import { currentNav, isAndroidLike, noSerialReason, serialKind } from "../usbserial/serial-api";
import { activeMethodName, isPortError, switchLabel, switchMethod } from "../usbserial/method-ui";
import { installFailureText } from "../devices/add-device";
import { FirmwareError, FirmwareImage, loadBundledFirmware, pinForChip, wrapLocalFirmware } from "./firmware";
import { EspToolLike, FlasherError, Stage, explainError, runFlash } from "./flasher";

/** What the dialog needs from the editor extension. */
export interface FlasherHost {
    /** Lets the user pick the serial port (must be called from a click handler). */
    choosePort(): Promise<unknown>;
    /** Closes the console connection so esptool can own the port. */
    disconnect(): Promise<void>;
    /** Uploads the ESPBlocks runtime plus a hello program (the existing raw-REPL uploader); optionally enables Bluetooth upload. */
    installRuntime(opts?: { enableBle?: boolean }): Promise<{ blePin?: string } | void>;
    /**
     * Installs ONLY the runtime (task 250): no flash, no hello program, existing files stay (same code as Add device > Install
     * runtime). Call it directly from the click. Rejects when the board cannot be reached.
     */
    installRuntimeOnly(log: (line: string) => void): Promise<{ backup: string | null }>;
    /** True when the selected board can upload over Bluetooth. */
    boardHasBle(): boolean;
    /** Opens the Bluetooth setup dialog. */
    openBluetooth(): void;
}

/** Test hook: a replacement for the esptool-js module (see test/e2e/flasher.test.js). */
function injectedEsptool(): EspToolLike | undefined {
    return (window as any).__espFlasherEsptool;
}

/** Loads esptool-js (an ES module bundle hosted next to the page) on first use. */
async function loadEsptool(): Promise<EspToolLike> {
    const injected = injectedEsptool();
    if (injected) return injected;
    const url = new URL("vendor/esptool-js.js", location.href).href;
    // dynamic import() through Function: the editor bundle is CommonJS and must not rewrite it
    return (new Function("u", "return import(u)"))(url) as Promise<EspToolLike>;
}

/** Creates an element with attributes / children in one call. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids);
    return e;
}

/** Adds the "Flash firmware" button to the header bar and returns it. */
export function installFlasherButton(host: FlasherHost): HTMLButtonElement {
    const b = el("button", { id: "esp-flash-button", textContent: "Flash firmware", title: "Install MicroPython on a new board" });
    b.style.background = "#0b7a75";
    b.addEventListener("click", () => openFlasherDialog(host));
    addHeaderButton(b);
    return b;
}

let dialogOpen = false;

/** Opens the dialog (one at a time). */
export function openFlasherDialog(host: FlasherHost): void {
    if (dialogOpen) return;
    dialogOpen = true;
    const kind = serialKind(currentNav());
    const hasSerial = !!kind;
    const android = isAndroidLike(currentNav());
    let running = false;
    let installing = false;                                 // a runtime install is under way: the dialog cannot be closed
    let cancelled = false;

    // ---- layout -------------------------------------------------------------------------------------------------
    const overlay = el("div", { id: "esp-flasher" });
    overlay.style.cssText = "position:fixed;inset:0;z-index:2000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center";
    const box = el("div");
    box.style.cssText = "background:#fff;color:#1b2a2a;border-radius:8px;width:560px;max-width:94vw;max-height:92vh;overflow:auto;" +
        "padding:18px 22px;font:14px/1.45 sans-serif;box-shadow:0 4px 24px rgba(0,0,0,.5)";
    const notice = el("p", { className: "esp-flasher-notice" });
    notice.textContent = hasSerial
        ? "Flashing installs MicroPython on the board and ERASES everything on it. " + (android
            ? "Use Chrome, a USB data cable and an OTG adapter; Android asks once for permission to use the board."
            : "Use Chrome or Edge, a USB data cable, and on Windows / macOS the CH9102 USB driver.")
        : noSerialReason(currentNav()) + " Open the page in Chrome (Android 13 or newer, or desktop) to flash the board.";
    notice.style.cssText = "background:" + (hasSerial ? "#fff6e0" : "#fde4e4") + ";padding:8px 10px;border-radius:4px";

    const backup = el("input", { type: "checkbox", id: "esp-flasher-backup" });
    const backupLabel = el("label", {}, backup, " Back up the current flash first (saved as a .bin file). The iot:bit has 8 MB: this takes about 3 to 6 minutes at 460800 baud (twice as long at the 230400 default of Android).");
    const baud = el("select", { id: "esp-flasher-baud" });
    for (const b of [115200, 230400, 460800, 921600]) baud.append(el("option", { value: String(b), textContent: String(b), selected: b === (android ? 230400 : 460800) }));
    const baudLabel = el("label", {}, "Speed (baud): ", baud, "  (lower it when the transfer fails)");

    const bundled = el("input", { type: "radio", name: "esp-fw", id: "esp-flasher-bundled", checked: true });
    const local = el("input", { type: "radio", name: "esp-fw", id: "esp-flasher-local" });
    const file = el("input", { type: "file", id: "esp-flasher-file", accept: ".bin" });
    file.addEventListener("change", () => { local.checked = true; });
    const fwBox = el("div", {},
        el("label", {}, bundled, ` Bundled MicroPython for the detected chip (${Object.values(FIRMWARE_PINS).map(p => p.board).join(" / ")} ${Object.values(FIRMWARE_PINS)[0].version}; SHA-256 checked before flashing)`), el("br"),
        el("label", {}, local, " Own firmware file (.bin, written to 0x1000): "), file);

    const status = el("div", { id: "esp-flasher-status", textContent: "Ready." });
    status.style.cssText = "margin-top:10px;font-weight:bold";
    const bar = el("progress", { id: "esp-flasher-progress", max: 1, value: 0 });
    bar.style.cssText = "width:100%;margin-top:6px";
    const error = el("div", { id: "esp-flasher-error" });
    error.style.cssText = "color:#a40000;margin-top:6px;white-space:pre-wrap";
    const log = el("pre", { id: "esp-flasher-log" });
    log.style.cssText = "background:#10181c;color:#cfe8e4;font:11px/1.3 monospace;height:110px;overflow:auto;margin:8px 0;padding:6px;white-space:pre-wrap";

    const start = el("button", { id: "esp-flasher-start", textContent: "Connect and flash", disabled: !hasSerial });
    const bleBox = el("input", { type: "checkbox", id: "esp-flasher-ble", checked: host.boardHasBle(), disabled: !host.boardHasBle() });
    const bleLabel = el("label", { className: "esp-flasher-blelabel" }, bleBox, " Enable Bluetooth upload (iot:bit / Matrix-bit): wireless Download later, protected by a PIN");
    bleLabel.style.display = "none";                       // shown together with the install button
    const blePin = el("div", { id: "esp-flasher-blepin" });
    blePin.style.cssText = "font:bold 16px monospace;margin-top:6px";
    const install = el("button", { id: "esp-flasher-install", textContent: "Install runtime now" });
    install.style.display = "none";
    // runtime only (task 250): for a board that already runs MicroPython, clearly apart from the erasing flash above
    const runtimeOnly = el("button", { id: "esp-flasher-runtime-only", textContent: "Install runtime only (no flash)", disabled: !hasSerial,
        title: "Writes only the ESPBlocks runtime: nothing is erased, your files stay" });
    const runtimeNote = el("p", { id: "esp-flasher-runtime-note", textContent: "MicroPython is already on the board (for example Add device found it)? Then the flash is not needed: this writes only the ESPBlocks runtime, nothing is erased and your files stay." });
    runtimeNote.style.cssText = "margin:4px 0;color:#245";
    const runtimeBox = el("div", { id: "esp-flasher-runtime-box" }, runtimeNote, runtimeOnly);
    runtimeBox.style.cssText = "border-top:1px solid #ccd;margin-top:12px;padding-top:8px";
    const bleSetup = el("button", { id: "esp-flasher-ble-setup", textContent: "Bluetooth setup ...", title: "Switch wireless upload on or off over USB" });
    bleSetup.addEventListener("click", () => host.openBluetooth());
    const close = el("button", { id: "esp-flasher-close", textContent: "Close" });
    // permanently tappable (also before the first attempt): switches between Web Serial and WebUSB
    const methodText = () => "USB method: " + activeMethodName() + (switchLabel() ? " (tap to change)" : "");
    const methodLine = el("button", { id: "esp-flasher-method", textContent: methodText(), title: "Switch between Web Serial and WebUSB" });
    methodLine.style.cssText = "font-size:12px;color:#245;margin-top:4px;background:none;border:0;padding:6px 0;text-decoration:underline;cursor:pointer;text-align:left";
    const switchBtn = el("button", { id: "esp-flasher-switch", textContent: switchLabel() || "" });
    switchBtn.style.display = "none";                       // shown after an empty / cancelled port chooser
    const doSwitch = () => {
        switchMethod();
        methodLine.textContent = methodText();
        switchBtn.textContent = switchLabel() || "";
        error.textContent = "";
        setStatus(`Switched to ${activeMethodName()}. Press Connect and flash again.`);
    };
    switchBtn.addEventListener("click", doSwitch);
    methodLine.addEventListener("click", () => { if (switchLabel()) doSwitch(); });
    const buttons = el("div", {}, start, " ", install, " ", bleSetup, " ", switchBtn, " ", close);
    buttons.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;margin-top:6px";
    for (const b of [start, install, runtimeOnly, bleSetup, switchBtn, close]) { b.style.minHeight = "40px"; b.style.padding = "6px 14px"; }      // touch targets (keeps install's display:none)

    box.append(el("h3", { textContent: "Flash MicroPython firmware" }), notice, el("p", {}, backupLabel), el("p", {}, baudLabel),
        fwBox, methodLine, status, bar, error, log, bleLabel, blePin, buttons, runtimeBox);
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    // ---- behaviour ----------------------------------------------------------------------------------------------
    const addLog = (line: string) => { log.textContent += line.replace(/\r/g, "") + (line.endsWith("\n") ? "" : "\n"); log.scrollTop = log.scrollHeight; };
    const setStatus = (text: string) => { status.textContent = text; };
    const stages: Record<Stage, string> = { connect: "1/4", backup: "backup", erase: "2/4", write: "3/4", reset: "4/4", done: "" };

    /** Resolves the firmware image for the detected chip: the bundled one for its family or the local file. */
    async function pickFirmware(chipName: string): Promise<FirmwareImage> {
        const match = pinForChip(FIRMWARE_PINS, chipName);
        if (!match) throw new FlasherError(`This board has a ${chipName} chip. Only ESP32 and ESP32-S2 boards are supported; nothing was changed.`, "chip");
        if (local.checked) {
            const f = file.files && file.files[0];
            if (!f) throw new FirmwareError("Choose a .bin file first.");
            return wrapLocalFirmware(new Uint8Array(await f.arrayBuffer()), f.name, match.pin.offset);
        }
        return loadBundledFirmware(match.pin, location.href);
    }

    /** The whole click: verify firmware, pick port, flash. */
    async function onStart(): Promise<void> {
        if (installing) return;
        running = true; cancelled = false;
        error.textContent = ""; install.style.display = "none"; bleLabel.style.display = "none"; blePin.textContent = ""; bar.value = 0;
        start.disabled = true; runtimeOnly.disabled = true; close.textContent = "Cancel";
        try {
            addLog("USB method: " + activeMethodName());
            const port = await host.choosePort();           // still inside the click's user activation
            await host.disconnect();                          // the console may hold the port
            const esptool = await loadEsptool();
            const result = await runFlash({
                esptool, port, baudrate: Number(baud.value), backup: backup.checked,
                resolveFirmware: async chipName => {
                    setStatus("Checking the firmware ...");
                    const firmware = await pickFirmware(chipName);
                    addLog(`Firmware: ${firmware.label}, ${firmware.data.length} bytes, SHA-256 ${firmware.sha256}${firmware.pinned ? " (matches the pinned value)" : " (not pinned)"}`);
                    return firmware;
                },
                onBackup: (data, chip) => { downloadBytes(`flash-backup-${chip.split(" ")[0].toLowerCase()}.bin`, data, "application/octet-stream"); addLog("Backup saved: " + data.length + " bytes"); },
                onStage: (s, text) => { setStatus((stages[s] ? `[${stages[s]}] ` : "") + text); },
                onProgress: f => { bar.value = f; },
                onLog: addLog,
                isCancelled: () => cancelled
            });
            bar.value = 1;
            addLog(`Done: ${result.chip}, flash ${result.flashSize}.`);
            install.style.display = "";
            bleLabel.style.display = "";
        } catch (e) {
            const err = e instanceof FirmwareError ? e : explainError(e);
            error.textContent = err.message;
            if (isPortError(e) && switchLabel()) { switchBtn.textContent = switchLabel()!; switchBtn.style.display = ""; }
            setStatus(err instanceof FlasherError && err.code === "cancelled" ? "Cancelled." : "Failed.");
            if (err instanceof FlasherError && err.code === "cancelled") error.textContent = "Cancelled. The board may have no firmware now: run the flasher again.";
        } finally {
            running = false; start.disabled = !hasSerial; runtimeOnly.disabled = !hasSerial; close.textContent = "Close";
        }
    }

    start.addEventListener("click", () => void onStart());
    install.addEventListener("click", async () => {
        if (installing) return;
        installing = true;
        install.disabled = true; start.disabled = true; runtimeOnly.disabled = true; close.disabled = true;
        setStatus("Installing the runtime ...");
        try {
            await new Promise(r => setTimeout(r, 1500));      // let MicroPython finish its first boot (formats the file system)
            const result = await host.installRuntime({ enableBle: bleBox.checked });
            setStatus("Runtime installed. The board is ready: press Download in the editor.");
            if (result && result.blePin) blePin.textContent = "Bluetooth PIN: " + result.blePin + "  (write it down; it is also saved in this browser)";
        } catch (e) {
            error.textContent = "Runtime upload failed: " + ((e as Error).message || e) + "\nPress the button again or use Download in the editor.";
            setStatus("Failed.");
        } finally {
            installing = false;
            install.disabled = false; start.disabled = !hasSerial; runtimeOnly.disabled = !hasSerial; close.disabled = false;
        }
    });
    // runtime only: the host call comes first in the handler (the click's user activation is needed for a port chooser)
    runtimeOnly.addEventListener("click", async () => {
        if (installing || running) return;
        installing = true;
        error.textContent = ""; blePin.textContent = "";
        install.disabled = true; start.disabled = true; runtimeOnly.disabled = true; close.disabled = true;
        setStatus("Installing the runtime (about 20 seconds, keep the cable plugged in) ...");
        try {
            const r = await host.installRuntimeOnly(line => { setStatus("Installing the runtime: " + line.trim()); addLog(line); });
            setStatus("Runtime installed; nothing was erased." + (r.backup ? ` Your own main.py was saved as ${r.backup}.` : "") + " Open or create a project and press Download.");
        } catch (e) {
            error.textContent = installFailureText(e, x => String((x as Error).message || x)) + "\nIf MicroPython does not answer, use Connect and flash.";
            setStatus("Failed.");
        } finally {
            installing = false;
            install.disabled = false; start.disabled = !hasSerial; runtimeOnly.disabled = !hasSerial; close.disabled = false;
        }
    });
    close.addEventListener("click", () => {
        if (installing) return;
        if (running) { cancelled = true; setStatus("Cancelling ..."); return; }
        overlay.remove();
        dialogOpen = false;
    });
}
