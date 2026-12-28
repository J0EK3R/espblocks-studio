// transport.ts - byte transport abstraction between the editor logic and a serial port.
//
// RawRepl and Uploader only know the small `Transport` interface, so they can be unit
// tested against a child process (MicroPython unix port) or a fake. `SerialTransport`
// adapts a Web Serial `SerialPort`.

/** Minimal duplex byte channel. */
export interface Transport {
    /** Sends bytes to the board. */
    write(data: Uint8Array): Promise<void>;
    /** Installs the single consumer of incoming bytes (null = discard). */
    setDataHandler(handler: ((data: Uint8Array) => void) | null): void;
    /** Pulses reset lines (hard reset); optional, not every transport supports it. */
    hardReset?(): Promise<void>;
    /** Closes the connection. */
    close(): Promise<void>;
}

/** The part of the Web Serial SerialPort API that we use (also implemented by test fakes). */
export interface SerialPortLike {
    readable: ReadableStream<Uint8Array> | null;
    writable: WritableStream<Uint8Array> | null;
    open(options: { baudRate: number }): Promise<void>;
    close(): Promise<void>;
    setSignals?(signals: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>;
}

/**
 * Transport over a Web Serial port. Starts a background read loop on open().
 */
export class SerialTransport implements Transport {
    private handler: ((data: Uint8Array) => void) | null = null;
    private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
    private closed = false;
    /** Called once when the port dies on its own (unplugged), not when `close()` was called. */
    onLost: (() => void) | null = null;
    /** True after the port died on its own. */
    lost = false;

    constructor(private port: SerialPortLike, private baudRate = 115200) { }

    /** Opens the port and starts reading. */
    async open(): Promise<void> {
        await this.port.open({ baudRate: this.baudRate });
        this.writer = this.port.writable!.getWriter();
        this.reader = this.port.readable!.getReader();
        void this.readLoop();
    }

    private async readLoop(): Promise<void> {
        try {
            while (!this.closed && this.reader) {
                const { value, done } = await this.reader.read();
                if (done) break;
                if (value && this.handler) this.handler(value);
            }
        } catch (e) {
            // port unplugged: the read fails; handled below
        }
        // the loop only ends by itself when the device went away (close() sets `closed` first)
        if (!this.closed) {
            this.lost = true;
            this.onLost?.();
        }
    }

    setDataHandler(handler: ((data: Uint8Array) => void) | null): void {
        this.handler = handler;
    }

    async write(data: Uint8Array): Promise<void> {
        await this.writer!.write(data);
    }

    /** Reset through the CH9102 auto-program circuit: RTS pulls EN low, DTR keeps IO0 high. */
    async hardReset(): Promise<void> {
        if (!this.port.setSignals) return;
        await this.port.setSignals({ dataTerminalReady: false, requestToSend: true });
        await new Promise(r => setTimeout(r, 120));
        await this.port.setSignals({ dataTerminalReady: false, requestToSend: false });
    }

    async close(): Promise<void> {
        this.closed = true;
        try { await this.reader?.cancel(); } catch (e) { /* ignore */ }
        try { this.reader?.releaseLock(); this.writer?.releaseLock(); } catch (e) { /* ignore */ }
        await this.port.close();
    }
}
