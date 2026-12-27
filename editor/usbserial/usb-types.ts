// usb-types.ts - the small slice of the WebUSB API (USBDevice and friends) that the USB serial drivers use.
//
// TypeScript 4.8 ships no WebUSB typings and the project avoids extra @types packages, so the used members are
// declared here. Real `USBDevice` objects and the fake devices of the unit tests both satisfy these interfaces.

/** One USB endpoint of an interface alternate. */
export interface UsbEndpointLike {
    endpointNumber: number;
    direction: "in" | "out";
    type: "bulk" | "interrupt" | "isochronous";
    packetSize: number;
}

/** One alternate setting of an interface. */
export interface UsbAlternateLike {
    alternateSetting: number;
    interfaceClass: number;
    interfaceSubclass: number;
    interfaceProtocol: number;
    endpoints: UsbEndpointLike[];
}

/** One interface of a configuration. */
export interface UsbInterfaceLike {
    interfaceNumber: number;
    alternates: UsbAlternateLike[];
}

/** One configuration of a device. */
export interface UsbConfigurationLike {
    configurationValue: number;
    interfaces: UsbInterfaceLike[];
}

/** Setup packet of a control transfer. */
export interface UsbSetupLike {
    requestType: "standard" | "class" | "vendor";
    recipient: "device" | "interface" | "endpoint" | "other";
    request: number;
    value: number;
    index: number;
}

/** Result of a bulk IN transfer. */
export interface UsbInResultLike {
    status: "ok" | "stall" | "babble";
    data?: DataView;
}

/** Result of an OUT transfer (bulk or control). */
export interface UsbOutResultLike {
    status: "ok" | "stall";
    bytesWritten: number;
}

/** The members of `USBDevice` that are used. */
export interface UsbDeviceLike {
    readonly vendorId: number;
    readonly productId: number;
    readonly productName?: string;
    readonly opened: boolean;
    readonly configuration: UsbConfigurationLike | null;
    readonly configurations: UsbConfigurationLike[];
    open(): Promise<void>;
    close(): Promise<void>;
    selectConfiguration(configurationValue: number): Promise<void>;
    claimInterface(interfaceNumber: number): Promise<void>;
    releaseInterface(interfaceNumber: number): Promise<void>;
    selectAlternateInterface(interfaceNumber: number, alternateSetting: number): Promise<void>;
    controlTransferOut(setup: UsbSetupLike, data?: Uint8Array): Promise<UsbOutResultLike>;
    transferIn(endpointNumber: number, length: number): Promise<UsbInResultLike>;
    transferOut(endpointNumber: number, data: Uint8Array): Promise<UsbOutResultLike>;
    clearHalt(direction: "in" | "out", endpointNumber: number): Promise<void>;
}

/** The members of `navigator.usb` that are used. */
export interface UsbLike {
    getDevices(): Promise<UsbDeviceLike[]>;
    requestDevice(options: { filters: Record<string, number>[] }): Promise<UsbDeviceLike>;
    addEventListener(type: "disconnect", listener: (ev: { device: UsbDeviceLike }) => void): void;
    removeEventListener(type: "disconnect", listener: (ev: { device: UsbDeviceLike }) => void): void;
}
