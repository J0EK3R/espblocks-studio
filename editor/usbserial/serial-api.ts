// serial-api.ts - the one place that decides HOW the editor talks to a USB serial adapter.
//
//  * Desktop browsers: Web Serial (`navigator.serial`), unchanged.
//  * Android: WebUSB (`navigator.usb`) with the drivers in this folder. Chrome on Android may also have
//    `navigator.serial`, but wired adapters only show up with Android 17 and a device that exposes them (otherwise the
//    chooser says "no compatible devices"), so WebUSB is preferred there.
// Everything else (upload, console, flasher, wireless setup dialogs, radio stick) asks `serialApi(navigator)`.

import { WebUsbSerialPort, findDriver, usbError } from "./usb-serial-port";
import { UsbDeviceLike, UsbLike } from "./usb-types";
import { WCH_VENDOR } from "./ch34x";

/** The serial API of the browser (Web Serial shaped). */
export interface SerialApi {
    getPorts(): Promise<any[]>;
    requestPort(options?: any): Promise<any>;
}

/** The members of `navigator` that matter here. */
export interface NavLike { serial?: any; usb?: any; userAgent?: string }

/** Which API is used. */
export type SerialKind = "web-serial" | "webusb";

/** USB vendor id of Espressif (native USB of the ESP32-S2). */
export const ESPRESSIF_VENDOR = 0x303a;
/** USB device class of CDC devices (generic serial adapters). */
const CDC_CLASS = 2;

/** True on Android browsers. */
export function isAndroid(nav: NavLike): boolean {
    return /Android/i.test(nav.userAgent || "");
}

/** The API that is used in this browser, or null when there is none. */
export function serialKind(nav: NavLike): SerialKind | null {
    if (isAndroid(nav) && nav.usb) return "webusb";
    if (nav.serial) return "web-serial";
    return null;
}

/** Why there is no USB serial in this browser (shown to the user). */
export function noSerialReason(nav: NavLike): string {
    return isAndroid(nav)
        ? "This browser has no WebUSB (use Chrome on Android 13 or newer)."
        : "This browser has no Web Serial (use Chrome or Edge).";
}

/** Maps Web Serial port filters ({usbVendorId, usbProductId}) to WebUSB device filters. */
function toUsbFilters(options: any): Record<string, number>[] {
    const wanted: any[] = options?.filters || [];
    const mapped = wanted
        .filter(f => f.usbVendorId !== undefined && (f.usbVendorId === WCH_VENDOR || f.usbVendorId === ESPRESSIF_VENDOR))
        .map(f => (f.usbProductId !== undefined ? { vendorId: f.usbVendorId, productId: f.usbProductId } : { vendorId: f.usbVendorId }));
    if (mapped.length) return mapped;
    // default: the chips of our boards plus any CDC serial device
    return [{ vendorId: WCH_VENDOR }, { vendorId: ESPRESSIF_VENDOR }, { classCode: CDC_CLASS }];
}

/** The Web Serial shaped API on top of WebUSB. One wrapper object per USB device, so state (open or not) is shared. */
export class WebUsbSerialApi implements SerialApi {
    private ports = new WeakMap<UsbDeviceLike, WebUsbSerialPort>();

    constructor(private usb: UsbLike) { }

    private portFor(device: UsbDeviceLike): WebUsbSerialPort {
        let p = this.ports.get(device);
        if (!p) { p = new WebUsbSerialPort(device, this.usb); this.ports.set(device, p); }
        return p;
    }

    /** Devices the user allowed before and that we have a driver for (no dialog). */
    async getPorts(): Promise<WebUsbSerialPort[]> {
        return (await this.usb.getDevices()).filter(d => findDriver(d)).map(d => this.portFor(d));
    }

    /**
     * Shows the browser's device chooser. Must be called straight from a click: no awaits before it.
     * A cancelled or empty chooser throws NotFoundError (the message says what to check); it is NOT retried.
     */
    async requestPort(options?: any): Promise<WebUsbSerialPort> {
        let device: UsbDeviceLike;
        try {
            device = await this.usb.requestDevice({ filters: toUsbFilters(options) });
        } catch (e) {
            if ((e as Error)?.name === "NotFoundError") {
                throw usbError("NotFoundError", "No USB serial device was selected. If the list was empty: use a USB data cable (not charge-only), " +
                    "an OTG adapter, check that the tablet's OTG / USB setting is on, and close other apps that use the board.");
            }
            throw e;
        }
        if (!findDriver(device)) {
            throw usbError("NotSupportedError", `The USB device ${device.productName || ""} (${device.vendorId.toString(16)}:${device.productId.toString(16)}) is not a supported USB serial adapter ` +
                "(supported: CH340/CH341, CH9102/CH343 and native ESP32-S2 USB).");
        }
        return this.portFor(device);
    }
}

let cached: { usb: UsbLike; api: WebUsbSerialApi } | null = null;

/** The serial API of this browser, or null. WebUSB wrappers are cached so every caller sees the same port objects. */
export function serialApi(nav: NavLike): SerialApi | null {
    const kind = serialKind(nav);
    if (kind === "webusb") {
        if (!cached || cached.usb !== nav.usb) cached = { usb: nav.usb, api: new WebUsbSerialApi(nav.usb) };
        return cached.api;
    }
    return kind === "web-serial" ? nav.serial : null;
}
