// driver.ts - the contract between the generic WebUSB serial port and a chip specific protocol.
//
// A driver knows (1) how to find its interfaces / bulk endpoints in the configuration descriptor and (2) which
// control requests set the baud rate and the DTR / RTS lines. Everything else (streams, reads, errors) is shared
// in usb-serial-port.ts.

import { UsbConfigurationLike, UsbSetupLike } from "./usb-types";

/** Where the data flows: which interfaces to claim and which endpoints carry the bytes. */
export interface Layout {
    /** Interface numbers to claim (CDC: the control and the data interface). */
    claim: number[];
    /** Alternate setting to select per interface number when it is not 0. */
    alternates: Record<number, number>;
    /** Interface number used as wIndex of class requests (CDC control interface). */
    controlInterface: number;
    epIn: number;
    epOut: number;
    /** wMaxPacketSize of the IN endpoint (read transfers are a multiple of it). */
    packetIn: number;
}

/** Sends one control request to the device (serialised by the port). */
export type ControlOut = (setup: UsbSetupLike, data?: Uint8Array) => Promise<void>;

/** A chip family. */
export interface UsbSerialDriver {
    /** Short name for messages. */
    readonly name: string;
    /** Returns the layout when the configuration belongs to this chip family, else null. */
    match(vendorId: number, productId: number, config: UsbConfigurationLike): Layout | null;
    /** Configures the UART (8N1 at `baud`) and releases DTR / RTS. */
    init(ctl: ControlOut, layout: Layout, baud: number): Promise<void>;
    /** Changes the baud rate while the port stays open. */
    setBaudRate(ctl: ControlOut, layout: Layout, baud: number): Promise<void>;
    /** Sets both control lines (true = asserted, i.e. the pin is LOW at the chip). */
    setSignals(ctl: ControlOut, layout: Layout, dtr: boolean, rts: boolean): Promise<void>;
}
