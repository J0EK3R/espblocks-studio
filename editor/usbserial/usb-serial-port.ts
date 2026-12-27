// usb-serial-port.ts - a Web Serial like `SerialPort` on top of WebUSB (Android Chrome has no usable Web Serial for
// wired boards, see docs/decisions.md D9).
//
// The object offers what SerialTransport, the stick and esptool-js (0.8.0 `Transport`) use of a SerialPort:
//   open({baudRate}) / close()        re-openable; `readable` / `writable` are created anew on every open
//   readable / writable               byte streams; null while closed
//   setSignals({dataTerminalReady, requestToSend})   missing members keep their value
//   setBaudRate(baud)                 in-place baud change (esptool-js uses it instead of close + open)
//   getInfo()                         { usbVendorId, usbProductId }
// Reading keeps READ_AHEAD bulk IN transfers in flight at all times, so the chip's small FIFO is drained while the
// page processes the previous chunk (single transfers lose bytes at 460800 baud and above). A stalled endpoint is
// cleared and read again, a vanished device errors the readable stream like Web Serial's "device has been lost".

import { ControlOut, Layout, UsbSerialDriver } from "./driver";
import { UsbDeviceLike, UsbLike, UsbSetupLike } from "./usb-types";
import { ch34xDriver } from "./ch34x";
import { cdcAcmDriver } from "./cdc-acm";

/** Bulk IN transfers kept in flight. */
export const READ_AHEAD = 4;
/** One bulk IN transfer asks for this many packets. */
const READ_PACKETS = 8;
/** Largest single bulk OUT transfer. */
const WRITE_CHUNK = 4096;

/** The chip drivers, most specific first (CDC-ACM only claims devices that really have a CDC interface pair). */
const DRIVERS: UsbSerialDriver[] = [cdcAcmDriver, ch34xDriver];

/** Finds the driver and layout for a device from its configuration descriptor, or null when it has no driver. */
export function findDriver(device: UsbDeviceLike): { driver: UsbSerialDriver; layout: Layout } | null {
    const config = device.configuration || device.configurations[0];
    if (!config) return null;
    for (const driver of DRIVERS) {
        const layout = driver.match(device.vendorId, device.productId, config);
        if (layout) return { driver, layout };
    }
    return null;
}

/** An error shaped like the DOMException that Web Serial throws, so existing error handling keeps working. */
export function usbError(name: string, message: string): Error {
    const e = new Error(message);
    e.name = name;
    return e;
}

/** A SerialPort-like object for one WebUSB device. */
export class WebUsbSerialPort {
    readable: ReadableStream<Uint8Array> | null = null;
    writable: WritableStream<Uint8Array> | null = null;

    private driver: UsbSerialDriver | null = null;
    private layout: Layout | null = null;
    private claimed: number[] = [];
    private dtr = false;
    private rts = false;
    private running = false;
    private pump: Promise<void> = Promise.resolve();
    private readController: ReadableStreamDefaultController<Uint8Array> | null = null;
    private controlQueue: Promise<void> = Promise.resolve();
    private readonly onUsbDisconnect = (ev: { device: UsbDeviceLike }) => { if (ev.device === this.device) this.handleLost(); };

    /** `usb` (navigator.usb) is only used for the unplug event; the unit tests pass a fake. */
    constructor(readonly device: UsbDeviceLike, private usb: UsbLike | null = null) { }

    /** USB ids, like SerialPort.getInfo(). */
    getInfo(): { usbVendorId: number; usbProductId: number } {
        return { usbVendorId: this.device.vendorId, usbProductId: this.device.productId };
    }

    /** True while the port is open. */
    get isOpen(): boolean { return this.running; }

    /** Opens the device, claims its interfaces, configures the UART and starts the streams. */
    async open(options: { baudRate: number }): Promise<void> {
        if (this.running) throw usbError("InvalidStateError", "Failed to open serial port: the port is already open.");
        if (!findDriver(this.device)) throw usbError("NotSupportedError", "Failed to open serial port: this USB device is not a supported USB serial adapter.");
        try {
            if (!this.device.opened) await this.device.open();
            if (!this.device.configuration) await this.device.selectConfiguration(this.device.configurations[0].configurationValue);
            // the layout must come from the selected configuration (it can differ from configurations[0])
            const found = findDriver(this.device);
            if (!found) throw new Error("no serial interface in the active USB configuration");
            this.driver = found.driver;
            this.layout = found.layout;
            for (const n of this.layout.claim) { await this.device.claimInterface(n); this.claimed.push(n); }
            for (const [n, alt] of Object.entries(this.layout.alternates)) await this.device.selectAlternateInterface(Number(n), alt);
            this.dtr = false;
            this.rts = false;
            await this.driver.init(this.control, this.layout, options.baudRate);
        } catch (e) {
            await this.release();
            const text = String((e as Error)?.message || e);
            // SecurityError = Android refused the permission, otherwise the interface is usually held by another app
            throw usbError(/Security|permission|denied/i.test(text + (e as Error)?.name) ? "SecurityError" : "NetworkError",
                `Failed to open serial port: could not claim the USB interface (${text}). Another app or browser tab may be using the device, or Android did not grant access.`);
        }
        this.running = true;
        this.usb?.addEventListener("disconnect", this.onUsbDisconnect);
        this.createStreams();
    }

    /** Changes the baud rate while open. */
    async setBaudRate(baud: number): Promise<void> {
        if (!this.driver || !this.layout) throw usbError("InvalidStateError", "The port is not open.");
        await this.driver.setBaudRate(this.control, this.layout, baud);
    }

    /** Sets DTR / RTS; a member that is not given keeps its value. `break` is ignored (not needed for flashing). */
    async setSignals(signals: { dataTerminalReady?: boolean; requestToSend?: boolean; break?: boolean }): Promise<void> {
        if (!this.driver || !this.layout) throw usbError("InvalidStateError", "The port is not open.");
        if (signals.dataTerminalReady !== undefined) this.dtr = signals.dataTerminalReady;
        if (signals.requestToSend !== undefined) this.rts = signals.requestToSend;
        await this.driver.setSignals(this.control, this.layout, this.dtr, this.rts);
    }

    /** Stops the streams, releases the interfaces and closes the device. Safe to call twice and after an unplug. */
    async close(): Promise<void> {
        const wasRunning = this.running;
        this.running = false;
        this.usb?.removeEventListener("disconnect", this.onUsbDisconnect);
        if (wasRunning) { try { this.readController?.close(); } catch (e) { /* already cancelled or errored */ } }
        this.readController = null;
        this.readable = null;
        this.writable = null;
        await this.release();
        await this.pump.catch(() => { });
    }

    /** The device vanished (unplugged): error the stream like Web Serial does and free everything. */
    handleLost(): void {
        if (!this.running) return;
        this.fail(usbError("NetworkError", "The device has been lost."));
    }

    // ---- internals --------------------------------------------------------------------------------------------

    /** Control transfers, one after the other (the chip drivers send several requests in a row). */
    private control: ControlOut = (setup: UsbSetupLike, data?: Uint8Array) => {
        const run = this.controlQueue.then(async () => {
            const r = await this.device.controlTransferOut(setup, data);
            if (r.status !== "ok") throw new Error(`control request 0x${setup.request.toString(16)} failed: ${r.status}`);
        });
        this.controlQueue = run.then(() => undefined, () => undefined);
        return run;
    };

    /** Releases claimed interfaces and closes the device (errors after an unplug are ignored). */
    private async release(): Promise<void> {
        const claimed = this.claimed;
        this.claimed = [];
        if (!this.device.opened) return;
        for (const n of claimed) { try { await this.device.releaseInterface(n); } catch (e) { /* gone */ } }
        try { await this.device.close(); } catch (e) { /* gone */ }
    }

    /** Ends the port after an I/O error: the readable stream errors, the device is released. */
    private fail(error: Error): void {
        const wasRunning = this.running;
        this.running = false;
        try { this.readController?.error(error); } catch (e) { /* stream already closed */ }
        this.readController = null;
        if (wasRunning) void this.release();
    }

    /** Creates the readable / writable streams and starts the read pump. */
    private createStreams(): void {
        const layout = this.layout!;
        const device = this.device;
        this.readable = new ReadableStream<Uint8Array>({
            start: controller => { this.readController = controller; this.pump = this.readPump(controller, layout); },
            cancel: () => { this.running = false; }
        }, { highWaterMark: 1 << 20 });      // never apply back pressure to the USB side: dropping is worse than buffering
        this.writable = new WritableStream<Uint8Array>({
            write: async chunk => {
                for (let i = 0; i < chunk.length; i += WRITE_CHUNK) {
                    const r = await device.transferOut(layout.epOut, chunk.subarray(i, i + WRITE_CHUNK));
                    if (r.status !== "ok") throw usbError("NetworkError", `USB write failed: ${r.status}`);
                }
            }
        });
    }

    /** Keeps READ_AHEAD transfers in flight and forwards the data in order. */
    private async readPump(controller: ReadableStreamDefaultController<Uint8Array>, layout: Layout): Promise<void> {
        const size = Math.max(layout.packetIn, 8) * READ_PACKETS;
        const inflight: ReturnType<UsbDeviceLike["transferIn"]>[] = [];
        try {
            while (this.running) {
                while (inflight.length < READ_AHEAD) {
                    const p = this.device.transferIn(layout.epIn, size);
                    p.catch(() => { });              // errors are handled when the transfer is awaited below
                    inflight.push(p);
                }
                const r = await inflight.shift()!;
                if (!this.running) return;
                if (r.status === "ok") {
                    if (r.data && r.data.byteLength > 0) controller.enqueue(new Uint8Array(r.data.buffer.slice(r.data.byteOffset, r.data.byteOffset + r.data.byteLength)));
                } else {
                    await this.device.clearHalt("in", layout.epIn);       // stall / babble: clear and read on
                }
            }
        } catch (e) {
            if (this.running) this.fail(usbError("NetworkError", "The device has been lost: " + String((e as Error)?.message || e)));
        }
    }
}
