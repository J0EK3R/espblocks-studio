// ch34x.ts - WebUSB driver for the WCH CH340 / CH341 USB-UART bridges (vendor specific interface, class 0xFF).
// This is the chip of the Fox:bit.
//
// Protocol (vendor control requests, the same ones the MIT licensed usb-serial-for-android and the Apache-2.0
// esptool-js WebUSBSerialPort use; written from the protocol description, no code copied):
//   0xA1 (0, 0)            initialise the chip
//   0x9A (0x1312, a)       baud divisor, high part  (a = prescaler factor high byte | divisor | 0x80)
//   0x9A (0x0F2C, b)       baud divisor, low part   (b = prescaler factor low byte)
//   0x9A (0x2518, lcr)     line control: 0xC0 (RX + TX enable) | 0x03 (8 data bits) = 8N1
//   0xA4 (~lines, 0)       modem lines, ACTIVE LOW: bit 5 (0x20) = DTR, bit 6 (0x40) = RTS, a set bit in the
//                          inverted value releases the pin. Value 0xFF9F therefore asserts both lines.
// The CH9102 / CH343 (PID 0x55D4 / 0x55D3) are NOT handled here: they present a standard CDC-ACM interface
// (see cdc-acm.ts), like Linux treats them as ttyACM.

import { ControlOut, Layout, UsbSerialDriver } from "./driver";
import { UsbConfigurationLike } from "./usb-types";

/** USB vendor id of WCH (Nanjing Qinheng Microelectronics). */
export const WCH_VENDOR = 0x1a86;
const VENDOR_CLASS = 0xff;
const BAUDBASE_FACTOR = 1532620800;
const BAUDBASE_DIVMAX = 3;
const LCR_8N1 = 0x80 | 0x40 | 0x03;     // 0x80 = RX enable, 0x40 = TX enable, 0x03 = 8 data bits (8N1)
const REQ_INIT = 0xa1;
const REQ_WRITE_REG = 0x9a;
const REQ_MODEM = 0xa4;

/**
 * Computes the two 16 bit register values of a baud rate. `actual` is the rate the chip really produces
 * (the divisor is an integer, so it differs slightly from the request; at 921600 it is 921624).
 */
export function ch34xDivisor(baud: number): { a: number; b: number; actual: number } {
    if (!(baud > 0)) throw new Error(`Invalid baud rate ${baud}`);
    let factor = Math.floor(BAUDBASE_FACTOR / baud);
    let divisor = BAUDBASE_DIVMAX;
    while (factor > 0xfff0 && divisor > 0) { factor >>= 3; divisor--; }     // slow rates need the prescaler
    if (factor > 0xfff0 || factor < 2) throw new Error(`The CH340 cannot do ${baud} baud`);
    const actual = Math.round(BAUDBASE_FACTOR / (factor << (3 * (BAUDBASE_DIVMAX - divisor))));
    const reg = 0x10000 - factor;
    // bit 7 of the divisor byte makes the chip forward short packets at once instead of waiting for 32 bytes
    return { a: (reg & 0xff00) | divisor | 0x80, b: reg & 0xff, actual };
}

/** Writes the two baud registers. */
async function writeBaud(ctl: ControlOut, baud: number): Promise<void> {
    const { a, b } = ch34xDivisor(baud);
    await ctl({ requestType: "vendor", recipient: "device", request: REQ_WRITE_REG, value: 0x1312, index: a });
    await ctl({ requestType: "vendor", recipient: "device", request: REQ_WRITE_REG, value: 0x0f2c, index: b });
}

/** The CH340 / CH341 driver. */
export const ch34xDriver: UsbSerialDriver = {
    name: "CH340/CH341",

    match(vendorId: number, _productId: number, config: UsbConfigurationLike): Layout | null {
        if (vendorId !== WCH_VENDOR) return null;
        for (const iface of config.interfaces) {
            for (const alt of iface.alternates) {
                if (alt.interfaceClass !== VENDOR_CLASS) continue;
                const epIn = alt.endpoints.find(e => e.type === "bulk" && e.direction === "in");
                const epOut = alt.endpoints.find(e => e.type === "bulk" && e.direction === "out");
                if (!epIn || !epOut) continue;
                return {
                    claim: [iface.interfaceNumber],
                    alternates: alt.alternateSetting ? { [iface.interfaceNumber]: alt.alternateSetting } : {},
                    controlInterface: iface.interfaceNumber,
                    epIn: epIn.endpointNumber, epOut: epOut.endpointNumber, packetIn: epIn.packetSize
                };
            }
        }
        return null;
    },

    async init(ctl: ControlOut, layout: Layout, baud: number): Promise<void> {
        await ctl({ requestType: "vendor", recipient: "device", request: REQ_INIT, value: 0, index: 0 });
        await writeBaud(ctl, baud);
        await ctl({ requestType: "vendor", recipient: "device", request: REQ_WRITE_REG, value: 0x2518, index: LCR_8N1 });
        await this.setSignals(ctl, layout, false, false);
    },

    /** In-place baud change; the line control register is written again with it (the chip applies both together). */
    async setBaudRate(ctl: ControlOut, _layout: Layout, baud: number): Promise<void> {
        await writeBaud(ctl, baud);
        await ctl({ requestType: "vendor", recipient: "device", request: REQ_WRITE_REG, value: 0x2518, index: LCR_8N1 });
    },

    async setSignals(ctl: ControlOut, _layout: Layout, dtr: boolean, rts: boolean): Promise<void> {
        const value = ~((dtr ? 0x20 : 0) | (rts ? 0x40 : 0)) & 0xffff;      // active low, see header
        await ctl({ requestType: "vendor", recipient: "device", request: REQ_MODEM, value, index: 0 });
    }
};
