// bletransport.ts - the Web Bluetooth link to a board: connect, notifications, writes, request / reply.
//
// `BleLink` only uses the small `BluetoothLike` interfaces below (a subset of navigator.bluetooth), so
// the tests inject a fake backed by the real board session (test/webserial/ble.test.js, test/e2e/ble.test.js).
// The link re-assembles frames, hands console frames to a callback and keeps all other frames in an inbox
// that request() / take() read from.

import { E, ERROR_TEXT, Frame, FrameReader, Hello, PROTO, RX_UUID, SERVICE_UUID, T, TX_UUID, encodeFrame, parseHello, readU16, replyOf } from "./protocol";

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

/** Error of the Bluetooth link or the board (code = ERROR frame code, 0 = local problem). */
export class BleError extends Error {
    constructor(message: string, public code = 0, public frame?: Frame) {
        super(message);
        this.name = "BleError";
    }
}

/** Readable message of an ERROR frame. */
export function errorFromFrame(f: Frame): BleError {
    const code = f.payload[0];
    if (code === E.LOCKED) return new BleError(`Too many wrong PINs. Try again in ${readU16(f.payload, 1)} seconds.`, code, f);
    return new BleError(`The board refused the request: ${ERROR_TEXT[code] || "error " + code}.`, code, f);
}

/** The chooser options for requestDevice(): boards named ESPBlocks-XXXX. */
export function requestOptions(): any {
    return { filters: [{ namePrefix: "ESPBlocks-" }], optionalServices: [SERVICE_UUID] };
}

/** Asks the browser for a board (shows the browser's chooser). */
export function requestBoard(bt: BluetoothLike): Promise<BluetoothDeviceLike> {
    return bt.requestDevice(requestOptions());
}

/** One GATT connection to a board. */
export class BleLink {
    private rx: CharacteristicLike | null = null;
    private reader = new FrameReader();
    private inbox: Frame[] = [];
    private wake: (() => void) | null = null;
    private listening = false;
    connected = false;
    /** Called for console frames (program output). */
    onConsole: ((data: Uint8Array) => void) | null = null;
    /** Called when the connection is lost. */
    onDisconnect: (() => void) | null = null;
    hello: Hello | null = null;

    constructor(public readonly device: BluetoothDeviceLike, private timeoutMs = 20000) { }

    get name(): string {
        return this.device.name || "ESPBlocks";
    }

    /** Opens the GATT connection, finds the service and starts notifications. */
    async connect(): Promise<void> {
        if (!this.device.gatt) throw new BleError("This device has no GATT server.");
        if (!this.listening) {
            this.device.addEventListener("gattserverdisconnected", () => this.lost());
            this.listening = true;
        }
        const server = await this.withTimeout(this.device.gatt.connect(), "connecting");
        const service = await this.withTimeout(server.getPrimaryService(SERVICE_UUID), "finding the upload service");
        this.rx = await service.getCharacteristic(RX_UUID);
        const tx = await service.getCharacteristic(TX_UUID);
        this.reader = new FrameReader();
        this.inbox = [];
        tx.addEventListener("characteristicvaluechanged", ev => this.onNotify(ev.target.value as DataView));
        await tx.startNotifications();
        this.connected = true;
    }

    /** Closes the connection on purpose. */
    disconnect(): void {
        this.connected = false;
        try { this.device.gatt?.disconnect(); } catch (e) { /* already gone */ }
        this.notifyWaiter();
    }

    private lost(): void {
        const was = this.connected;
        this.connected = false;
        this.notifyWaiter();
        if (was && this.onDisconnect) this.onDisconnect();
    }

    private notifyWaiter(): void {
        const w = this.wake;
        this.wake = null;
        if (w) w();
    }

    private onNotify(view: DataView): void {
        const bytes = new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
        for (const f of this.reader.push(bytes)) {
            if (f.type === T.CONSOLE) { if (this.onConsole) this.onConsole(f.payload); } else this.inbox.push(f);
        }
        this.notifyWaiter();
    }

    private withTimeout<T>(p: Promise<T>, what: string): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const t = setTimeout(() => reject(new BleError(`Timeout while ${what}.`)), this.timeoutMs);
            p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
        });
    }

    /** Writes one frame (with response: the ATT acknowledge paces the transfer). */
    async send(type: number, payload: Uint8Array = new Uint8Array(0)): Promise<void> {
        if (!this.connected || !this.rx) throw new BleError("The Bluetooth connection was lost.");
        await this.withTimeout(this.rx.writeValueWithResponse(encodeFrame(type, payload)), "sending to the board");
    }

    /** Removes and returns the first inbox frame matching `pred`; null when none is there right now. */
    takeNow(pred: (f: Frame) => boolean): Frame | null {
        const i = this.inbox.findIndex(pred);
        return i < 0 ? null : this.inbox.splice(i, 1)[0];
    }

    /** Drops all inbox frames matching `pred` (stale replies after a resynchronisation). */
    drop(pred: (f: Frame) => boolean): void {
        this.inbox = this.inbox.filter(f => !pred(f));
    }

    /** Waits for the first frame matching `pred`; rejects on disconnect or timeout. */
    async take(pred: (f: Frame) => boolean, what: string, timeoutMs = this.timeoutMs): Promise<Frame> {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            const f = this.takeNow(pred);
            if (f) return f;
            if (!this.connected) throw new BleError("The Bluetooth connection was lost.");
            const left = deadline - Date.now();
            if (left <= 0) throw new BleError(`Timeout while ${what}.`);
            await new Promise<void>(resolve => {
                const t = setTimeout(() => { this.wake = null; resolve(); }, Math.min(left, 200));
                this.wake = () => { clearTimeout(t); resolve(); };
            });
        }
    }

    /** Sends a command and returns the payload of its reply; an ERROR frame becomes a BleError. */
    async request(type: number, payload: Uint8Array = new Uint8Array(0), what = "waiting for the board"): Promise<Uint8Array> {
        this.drop(f => f.type === T.ERROR);                       // stale errors of an earlier resynchronisation
        await this.send(type, payload);
        const f = await this.take(x => x.type === replyOf(type) || x.type === T.ERROR, what);
        if (f.type === T.ERROR) throw errorFromFrame(f);
        return f.payload;
    }

    /** HELLO: learns MTU, nonce and salt. */
    async sayHello(): Promise<Hello> {
        const hello = parseHello(await this.request(T.HELLO, new Uint8Array(0), "greeting the board"));
        if (hello.proto !== PROTO) throw new BleError(`The board speaks upload protocol ${hello.proto}, this editor needs ${PROTO}. Update the runtime over USB.`);
        this.hello = hello;
        return hello;
    }

    /** Resolves when the connection drops (the board resets after FINISH) or after `ms`. */
    async waitForDisconnect(ms: number): Promise<boolean> {
        const end = Date.now() + ms;
        while (this.connected && Date.now() < end) await new Promise(r => setTimeout(r, 50));
        return !this.connected;
    }

    /** Re-opens the connection after the board restarted; retries until `ms` have passed. */
    async reconnect(ms: number): Promise<void> {
        const end = Date.now() + ms;
        let last: unknown = null;
        while (Date.now() < end) {
            try { await this.connect(); return; } catch (e) { last = e; await new Promise(r => setTimeout(r, 700)); }
        }
        throw last instanceof Error ? last : new BleError("The board did not come back.");
    }
}
