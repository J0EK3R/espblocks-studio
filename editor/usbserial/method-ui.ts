// method-ui.ts - the manual way out of a wrong USB method guess: a tappable "Try the other USB method" action.
//
// The editor picks Web Serial or WebUSB by detection (serial-api.ts). When the port chooser comes back empty or is cancelled
// the detection may be wrong (e.g. a tablet with mouse and keyboard), so the failure message is shown together with a button
// that switches the method. The switch only changes the stored setting: the next tap of Download / Connect opens the chooser
// (which needs a fresh user gesture anyway).

import { currentNav, methodName, otherMethod, serialKind, setUsbMethod } from "./serial-api";

/** True for the errors of an empty or cancelled port chooser (Web Serial and WebUSB both throw NotFoundError). */
export function isChooserError(e: unknown): boolean {
    const text = String((e as Error)?.message || e);
    return (e as Error)?.name === "NotFoundError" || /No port selected|No USB serial device/i.test(text);
}

/** "Web Serial" or "WebUSB": the method in use right now. */
export function activeMethodName(): string {
    return methodName(serialKind(currentNav()));
}

/**
 * Switches to the other method (stored in localStorage). Returns the name of the new method, or null when this browser offers only
 * one method.
 */
export function switchMethod(): string | null {
    const nav = currentNav();
    const other = otherMethod(nav);
    if (!other) return null;
    setUsbMethod(other === "webusb" ? "webusb" : "serial", window.localStorage);
    return methodName(other);
}

/** Label of the switch button ("Try the other USB method (WebUSB)"), or null when there is no other method. */
export function switchLabel(): string | null {
    const other = otherMethod(currentNav());
    return other ? `Try the other USB method (${methodName(other)})` : null;
}

/** Shows `message` in a small dialog with the switch button. */
export function offerOtherMethod(message: string): void {
    document.getElementById("esp-usb-method")?.remove();
    const overlay = document.createElement("div");
    overlay.id = "esp-usb-method";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2500;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center";
    const box = document.createElement("div");
    box.style.cssText = "background:#fff;color:#1b2a2a;border-radius:8px;width:460px;max-width:92vw;padding:16px 20px;font:14px/1.45 sans-serif";
    const text = document.createElement("p");
    text.textContent = message;
    text.style.whiteSpace = "pre-wrap";
    const method = document.createElement("p");
    method.id = "esp-usb-method-current";
    method.textContent = "USB method in use: " + activeMethodName();
    method.style.cssText = "font-weight:bold";
    const row = document.createElement("div");
    row.style.cssText = "display:flex;flex-wrap:wrap;gap:8px";
    const close = document.createElement("button");
    close.id = "esp-usb-method-close";
    close.textContent = "Close";
    close.addEventListener("click", () => overlay.remove());
    const label = switchLabel();
    if (label) {
        const sw = document.createElement("button");
        sw.id = "esp-usb-method-switch";
        sw.textContent = label;
        sw.addEventListener("click", () => {
            const name = switchMethod();
            method.textContent = `USB method in use: ${activeMethodName()}. Now press the button again (Download / Connect and flash).`;
            sw.textContent = switchLabel() || "";
            if (!name) sw.remove();
        });
        row.append(sw);
    }
    row.append(close);
    for (const b of Array.from(row.children) as HTMLElement[]) { b.style.minHeight = "40px"; b.style.padding = "6px 14px"; }
    box.append(text, method, row);
    overlay.append(box);
    document.body.appendChild(overlay);
}
