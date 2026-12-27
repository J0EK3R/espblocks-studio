// cdc-acm.ts - WebUSB driver for USB CDC-ACM serial devices: the native USB of the ESP32-S2 (Web-bit V2, VID 0x303A)
// and the WCH CH9102 / CH343 bridges (iot:bit, VID 0x1A86 PID 0x55D4 / 0x55D3), which present a standard
// CDC-ACM interface pair (communication class 0x02 + data class 0x0A).
//
// Class requests (USB CDC PSTN 1.2), all to the communication interface:
//   0x20 SET_LINE_CODING        data: dwDTERate (LE32), bCharFormat 0 = 1 stop bit, bParityType 0 = none, bDataBits 8
//   0x22 SET_CONTROL_LINE_STATE wValue bit 0 = DTR, bit 1 = RTS (1 = asserted)

import { ControlOut, Layout, UsbSerialDriver } from "./driver";
import { UsbConfigurationLike } from "./usb-types";

const CLASS_COMM = 0x02;
const CLASS_DATA = 0x0a;
const REQ_SET_LINE_CODING = 0x20;
const REQ_SET_CONTROL_LINE_STATE = 0x22;

/** Builds the 7 byte line coding structure for 8N1. */
export function lineCoding(baud: number): Uint8Array {
    const b = new Uint8Array(7);
    new DataView(b.buffer).setUint32(0, baud >>> 0, true);
    b[4] = 0; b[5] = 0; b[6] = 8;       // 1 stop bit, no parity, 8 data bits
    return b;
}

/** The CDC-ACM driver. */
export const cdcAcmDriver: UsbSerialDriver = {
    name: "CDC-ACM",

    match(_vendorId: number, _productId: number, config: UsbConfigurationLike): Layout | null {
        const comm = config.interfaces.find(i => i.alternates.some(a => a.interfaceClass === CLASS_COMM));
        if (!comm) return null;
        for (const iface of config.interfaces) {
            for (const alt of iface.alternates) {
                if (alt.interfaceClass !== CLASS_DATA) continue;
                const epIn = alt.endpoints.find(e => e.type === "bulk" && e.direction === "in");
                const epOut = alt.endpoints.find(e => e.type === "bulk" && e.direction === "out");
                if (!epIn || !epOut) continue;      // alternate 0 of a data interface usually has no endpoints
                return {
                    claim: [comm.interfaceNumber, iface.interfaceNumber],
                    alternates: alt.alternateSetting ? { [iface.interfaceNumber]: alt.alternateSetting } : {},
                    controlInterface: comm.interfaceNumber,
                    epIn: epIn.endpointNumber, epOut: epOut.endpointNumber, packetIn: epIn.packetSize
                };
            }
        }
        return null;
    },

    async init(ctl: ControlOut, layout: Layout, baud: number): Promise<void> {
        await this.setBaudRate(ctl, layout, baud);
        await this.setSignals(ctl, layout, false, false);
    },

    setBaudRate: (ctl: ControlOut, layout: Layout, baud: number) =>
        ctl({ requestType: "class", recipient: "interface", request: REQ_SET_LINE_CODING, value: 0, index: layout.controlInterface }, lineCoding(baud)),

    setSignals: (ctl: ControlOut, layout: Layout, dtr: boolean, rts: boolean) =>
        ctl({ requestType: "class", recipient: "interface", request: REQ_SET_CONTROL_LINE_STATE, value: (dtr ? 1 : 0) | (rts ? 2 : 0), index: layout.controlInterface })
};
