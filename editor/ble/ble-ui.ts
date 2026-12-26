// ble-ui.ts - dialogs for Bluetooth upload (plain DOM): PIN prompt, connection chooser, setup dialog,
// plus the texts that explain why Bluetooth is not available or why a connection failed.

import { BleError } from "./bletransport";

/** Result of the capability check. */
export interface BleSupport {
    ok: boolean;
    /** Why not (shown to the user); empty when ok. */
    reason: string;
}

/** The parts of `navigator` the check reads. */
export interface NavigatorLike {
    bluetooth?: unknown;
    userAgent?: string;
    platform?: string;
}

/** Decides whether Bluetooth upload can be offered for this board and browser, with a precise reason. */
export function describeBleSupport(boardHasBle: boolean, boardTitle: string, nav: NavigatorLike): BleSupport {
    if (!boardHasBle) return { ok: false, reason: `The ${boardTitle} has no Bluetooth (ESP32-S2 chip). Use the USB cable.` };
    if (nav.bluetooth) return { ok: true, reason: "" };
    const ua = nav.userAgent || "";
    if (/Firefox\//.test(ua)) return { ok: false, reason: "Firefox does not support Web Bluetooth. Use Chrome or Edge, or the USB cable." };
    if (/Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\//.test(ua)) return { ok: false, reason: "Safari does not support Web Bluetooth. Use Chrome or Edge, or the USB cable." };
    if (/Linux/.test(nav.platform || "") || /Linux/.test(ua)) {
        return { ok: false, reason: "Web Bluetooth is off in this browser. Open chrome://flags/#enable-web-bluetooth, enable it and restart the browser (Linux only)." };
    }
    return { ok: false, reason: "This browser has no Web Bluetooth. Use Chrome or Edge (a secure https:// page is required)." };
}

/** Turns an error of the Bluetooth upload into a message the user can act on. */
export function explainBleError(e: unknown): string {
    const err = e as { name?: string; message?: string };
    if (err && err.name === "NotFoundError") {
        return "No board was chosen or found. Make sure Bluetooth upload is enabled (Bluetooth button, over USB once), the board is powered, " +
            "and no other browser tab is connected to it.";
    }
    if (err && err.name === "SecurityError") return "The browser blocked Bluetooth for this page. Use https:// (or localhost) and allow Bluetooth.";
    if (err && err.name === "NetworkError") return "Could not connect to the board. Move closer, make sure no other tab or phone is connected to it, and try again.";
    if (e instanceof BleError) return e.message;
    return (err && err.message) || String(e);
}

/** Creates an element with a style string and children. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, css = "", props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
    const e = Object.assign(document.createElement(tag), props);
    if (css) e.style.cssText = css;
    e.append(...kids);
    return e;
}

const BOX_CSS = "background:#fff;color:#1b2a2a;border-radius:8px;width:440px;max-width:94vw;padding:16px 20px;font:14px/1.45 sans-serif;box-shadow:0 4px 24px rgba(0,0,0,.5)";
const BTN_CSS = "padding:6px 12px;border-radius:4px;border:0;background:#0b7a75;color:#fff;font:bold 13px sans-serif;cursor:pointer";

/** Opens a modal overlay (z-index above the editor) holding `box`; returns a function that removes it. */
function modal(id: string, box: HTMLElement): () => void {
    const overlay = el("div", "position:fixed;inset:0;z-index:2100;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center", { id });
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    return () => overlay.remove();
}

/** Asks for the 6 digit PIN of a board. Resolves with the PIN or null when cancelled. */
export function askPin(deviceName: string, wrong: boolean): Promise<string | null> {
    return new Promise(resolve => {
        const input = el("input", "font:18px monospace;letter-spacing:4px;width:8em;padding:4px", { id: "esp-ble-pin-input", type: "password", inputMode: "numeric", maxLength: 12, autocomplete: "off" });
        const ok = el("button", BTN_CSS, { id: "esp-ble-pin-ok", textContent: "Connect" });
        const cancel = el("button", BTN_CSS + ";background:#777", { id: "esp-ble-pin-cancel", textContent: "Cancel" });
        const msg = el("p", wrong ? "color:#a40000" : "", { id: "esp-ble-pin-message", textContent: wrong ? "That PIN was not accepted. Try again." : `Enter the PIN of ${deviceName}. You saw it when Bluetooth upload was enabled over USB.` });
        const box = el("div", BOX_CSS, {}, el("h3", "margin:0 0 8px", { textContent: "Bluetooth PIN" }), msg, input, el("div", "display:flex;gap:6px;margin-top:10px", {}, ok, cancel));
        const close = modal("esp-ble-pin", box);
        const done = (v: string | null) => { close(); resolve(v); };
        ok.addEventListener("click", () => done(input.value.trim() || null));
        cancel.addEventListener("click", () => done(null));
        input.addEventListener("keydown", ev => { if (ev.key === "Enter") ok.click(); });
        input.focus();
    });
}

/** What the connection chooser needs to know. */
export interface ChooserState {
    ble: BleSupport;
    serialOk: boolean;
}

/** Asks "USB cable" or "Bluetooth". `remember` tells whether to keep the answer. Resolves null when cancelled. */
export function chooseConnection(state: ChooserState): Promise<{ mode: "usb" | "ble"; remember: boolean } | null> {
    return new Promise(resolve => {
        const remember = el("input", "", { id: "esp-conn-remember", type: "checkbox", checked: false });
        const usb = el("button", BTN_CSS, { id: "esp-conn-usb", textContent: "USB cable", disabled: !state.serialOk });
        const ble = el("button", BTN_CSS, { id: "esp-conn-ble", textContent: "Bluetooth", disabled: !state.ble.ok, title: state.ble.reason });
        const cancel = el("button", BTN_CSS + ";background:#777", { id: "esp-conn-cancel", textContent: "Cancel" });
        const why = el("p", "color:#7a4a00;margin:6px 0", { id: "esp-conn-why", textContent: state.ble.ok ? "" : "Bluetooth: " + state.ble.reason });
        const box = el("div", BOX_CSS, {}, el("h3", "margin:0 0 8px", { textContent: "Send the program how?" }),
            el("div", "display:flex;gap:6px", {}, usb, ble, cancel), why,
            el("label", "display:block;margin-top:6px", {}, remember, " Remember my choice (change it in the Bluetooth dialog)"));
        const close = modal("esp-conn", box);
        const done = (mode: "usb" | "ble" | null) => { close(); resolve(mode ? { mode, remember: remember.checked } : null); };
        usb.addEventListener("click", () => done("usb"));
        ble.addEventListener("click", () => done("ble"));
        cancel.addEventListener("click", () => done(null));
    });
}

/** What the setup dialog may ask of the editor. */
export interface BleHost {
    support(): BleSupport;
    /** Installs runtime + enables Bluetooth over USB; resolves with the new PIN. */
    enableOverUsb(): Promise<string>;
    /** Removes /ble.json over USB. */
    disableOverUsb(): Promise<void>;
    /** Remembered connection mode of the Download button. */
    connectionPref(): "usb" | "ble" | null;
    setConnectionPref(mode: "usb" | "ble" | null): void;
    forgetPins(): void;
}

let setupOpen = false;

/** The "Bluetooth upload" dialog: status, enable / disable over USB, Download mode, PIN display. */
export function openBluetoothDialog(host: BleHost): void {
    if (setupOpen) return;
    setupOpen = true;
    const support = host.support();
    const status = el("p", "font-weight:bold", { id: "esp-ble-status", textContent: "" });
    const error = el("p", "color:#a40000;white-space:pre-wrap", { id: "esp-ble-error" });
    const pin = el("p", "font:bold 22px monospace;letter-spacing:4px;display:none;background:#eef7f6;padding:6px", { id: "esp-ble-pin-shown" });
    const enable = el("button", BTN_CSS, { id: "esp-ble-enable", textContent: "Enable over USB (new PIN)" });
    const disable = el("button", BTN_CSS + ";background:#a05a00", { id: "esp-ble-disable", textContent: "Disable over USB" });
    const useBle = el("button", BTN_CSS, { id: "esp-ble-use", textContent: "Download over Bluetooth", disabled: !support.ok });
    const useUsb = el("button", BTN_CSS, { id: "esp-ble-use-usb", textContent: "Download over USB" });
    const forget = el("button", BTN_CSS + ";background:#777", { id: "esp-ble-forget", textContent: "Forget saved PINs" });
    const close = el("button", BTN_CSS + ";background:#777", { id: "esp-ble-close", textContent: "Close" });
    const mode = () => { const p = host.connectionPref(); status.textContent = `Download uses: ${p === "ble" ? "Bluetooth" : p === "usb" ? "USB cable" : "USB cable (default)"}.`; };
    mode();
    const info = el("p", "", {}, "Upload programs wirelessly (iot:bit, Matrix-bit; Chrome or Edge). It is switched on over the USB cable once: " +
        "the board then advertises as ESPBlocks-XXXX and asks for a 6 digit PIN. The link is not encrypted, see docs/ble-upload.md.");
    const warn = el("p", "color:#7a4a00", { id: "esp-ble-support", textContent: support.ok ? "" : support.reason });
    const box = el("div", BOX_CSS, {}, el("h3", "margin:0 0 8px", { textContent: "Bluetooth upload" }), info, warn, status, pin, error,
        el("div", "display:flex;gap:6px;flex-wrap:wrap", {}, enable, disable), el("div", "display:flex;gap:6px;flex-wrap:wrap;margin-top:6px", {}, useBle, useUsb, forget),
        el("div", "margin-top:10px", {}, close));
    const remove = modal("esp-ble", box);
    const busy = async (fn: () => Promise<void>, doing: string) => {
        error.textContent = "";
        status.textContent = doing;
        enable.disabled = disable.disabled = true;
        try { await fn(); } catch (e) { error.textContent = explainBleError(e); } finally { enable.disabled = disable.disabled = false; }
    };
    enable.addEventListener("click", () => void busy(async () => {
        const p = await host.enableOverUsb();
        pin.textContent = p;
        pin.style.display = "";
        host.setConnectionPref("ble");
        status.textContent = "Enabled. Write the PIN down: " + p + " - it is also saved in this browser. The board restarts; then use Download.";
    }, "Installing the runtime and enabling Bluetooth over USB ..."));
    disable.addEventListener("click", () => void busy(async () => {
        await host.disableOverUsb();
        host.setConnectionPref("usb");
        status.textContent = "Bluetooth upload is off on the board again.";
    }, "Disabling over USB ..."));
    useBle.addEventListener("click", () => { host.setConnectionPref("ble"); mode(); });
    useUsb.addEventListener("click", () => { host.setConnectionPref("usb"); mode(); });
    forget.addEventListener("click", () => { host.forgetPins(); status.textContent = "Saved PINs forgotten."; });
    close.addEventListener("click", () => { remove(); setupOpen = false; });
}
