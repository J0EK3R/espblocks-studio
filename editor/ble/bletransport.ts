// bletransport.ts - the Web Bluetooth link to a board: connect, notifications, writes, request / reply.
//
// `BleLink` only uses the small `BluetoothLike` interfaces below (a subset of navigator.bluetooth), so
// the tests inject a fake backed by the real board session (test/webserial/ble.test.js, test/e2e/ble.test.js).
// The frame handling (inbox, request / reply) lives in the transport independent ProtocolLink.

import { MAX_WRITE, RX_UUID, SERVICE_UUID, TX_UUID } from "./protocol";
import { BleError, ProtocolLink, errorFromFrame } from "../upload/protocol-link";

export { BleError, errorFromFrame };

// ---- the subset of the Web Bluetooth API we use -------------------------------------------------------------------
export interface CharacteristicLike {
    value?: DataView | null;
    writeValueWithResponse(value: BufferSource): Promise<void>;
    startNotifications(): Promise<unknown>;
    addEventListener(type: "characteristicvaluechanged", listener: (ev: any) => void): void;
}
export interface ServiceLike { getCharacteristic(uuid: string): Promise<CharacteristicLike>; }
export interface GattServerLike {
    connected: boolean;
    connect(): Promise<GattServerLike>;
    disconnect(): void;
    getPrimaryService(uuid: string): Promise<ServiceLike>;
}
export interface BluetoothDeviceLike {
    name?: string;
    gatt?: GattServerLike;
    addEventListener(type: "gattserverdisconnected", listener: (ev: any) => void): void;
}
export interface BluetoothLike {
    requestDevice(options: any): Promise<BluetoothDeviceLike>;
}

/** The chooser options for requestDevice(): boards named ESPBlocks-XXXX. */
export function requestOptions(): any {
    return { filters: [{ namePrefix: "ESPBlocks-" }], optionalServices: [SERVICE_UUID] };
}

/** Asks the browser for a board (shows the browser's chooser). */
export function requestBoard(bt: BluetoothLike): Promise<BluetoothDeviceLike> {
    return bt.requestDevice(requestOptions());
}

/** One GATT connection to a board: a ProtocolLink over the Bluetooth service (a byte stream, frames may be split). */
export class BleLink extends ProtocolLink {
    private rx: CharacteristicLike | null = null;
    private listening = false;

    constructor(public readonly device: BluetoothDeviceLike, timeoutMs = 20000) {
        super(timeoutMs);
    }

    get name(): string {
        return this.device.name || "ESPBlocks";
    }

    /** One write is at most this many bytes (the board accepts frames up to its MTU, larger ones are split by the stack). */
    get maxWrite(): number {
        return MAX_WRITE;
    }

    /** Opens the GATT connection, finds the service and starts notifications. */
    protected async openTransport(): Promise<void> {
        if (!this.device.gatt) throw new BleError("This device has no GATT server.");
        if (!this.listening) {
            this.device.addEventListener("gattserverdisconnected", () => this.lost());
            this.listening = true;
        }
        const server = await this.withTimeout(this.device.gatt.connect(), "connecting");
        const service = await this.withTimeout(server.getPrimaryService(SERVICE_UUID), "finding the upload service");
        this.rx = await service.getCharacteristic(RX_UUID);
        const tx = await service.getCharacteristic(TX_UUID);
        tx.addEventListener("characteristicvaluechanged", ev => {
            const view = ev.target.value as DataView;
            this.pushBytes(new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength)));
        });
        await tx.startNotifications();
    }

    protected closeTransport(): void {
        this.device.gatt?.disconnect();
    }

    /** Writes with response: the ATT acknowledge paces the transfer. */
    protected async writeBytes(bytes: Uint8Array): Promise<void> {
        if (!this.rx) throw new BleError("The Bluetooth connection was lost.");
        await this.rx.writeValueWithResponse(bytes);
    }
}
