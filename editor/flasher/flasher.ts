// flasher.ts - the flashing procedure (no DOM): connect, check the chip, optional backup, erase + write +
// verify, hard reset. The esptool-js module is injected (EspToolLike) so the whole sequence can be tested
// with a fake; flasher-ui.ts provides the dialog around it.

import { FirmwareImage } from "./firmware";

/** The slice of esptool-js' ESPLoader that we use. */
export interface LoaderLike {
    main(): Promise<string>;
    chip: { CHIP_NAME: string };
    detectFlashSize(): Promise<string | undefined>;
    readFlash(addr: number, size: number, onPacket?: (packet: Uint8Array, done: number, total: number) => void): Promise<Uint8Array>;
    writeFlash(options: {
        fileArray: { data: Uint8Array; address: number }[];
        flashMode: string; flashFreq: string; flashSize: string;
        eraseAll: boolean; compress: boolean;
        reportProgress?: (fileIndex: number, written: number, total: number) => void;
    }): Promise<void>;
    after(mode: string): Promise<void>;
}

/** The slice of esptool-js' Transport that we use. */
export interface TransportLike {
    disconnect(): Promise<void>;
}

/** The esptool-js module (or a test double). */
export interface EspToolLike {
    ESPLoader: new (options: { transport: TransportLike; baudrate: number; romBaudrate: number; terminal: { clean(): void; writeLine(s: string): void; write(s: string): void } }) => LoaderLike;
    Transport: new (port: unknown, tracing?: boolean) => TransportLike;
}

/** Stages shown in the dialog. */
export type Stage = "connect" | "backup" | "erase" | "write" | "reset" | "done";

/** Everything one run needs. */
export interface FlashRequest {
    esptool: EspToolLike;
    port: unknown;
    /** Returns the (verified) image for the detected chip; throws when none exists. Called before anything is changed. */
    resolveFirmware: (chipName: string) => Promise<FirmwareImage>;
    baudrate: number;
    backup: boolean;
    /** Called with the flash dump when a backup was made (the UI saves it as a file). */
    onBackup: (data: Uint8Array, chip: string) => void;
    onStage: (stage: Stage, text: string) => void;
    /** Progress of the current stage, 0..1. */
    onProgress: (fraction: number) => void;
    onLog: (line: string) => void;
    /** Returns true when the user pressed Cancel; checked between packets. */
    isCancelled: () => boolean;
}

/** Result of a successful run. */
export interface FlashResult {
    chip: string;
    flashSize: string;
    backedUp: boolean;
}

/** An error with a message that is safe to show to the user as is. */
export class FlasherError extends Error {
    constructor(message: string, readonly code: "cancelled" | "chip" | "busy" | "connect" | "other") {
        super(message);
    }
}

/** Parses "8MB" style sizes from esptool-js into bytes (4 MB when unknown). */
export function flashSizeBytes(size: string | undefined): number {
    const m = /^(\d+)\s*MB$/i.exec(size || "");
    return (m ? parseInt(m[1], 10) : 4) * 1024 * 1024;
}

/** Translates low-level errors of Web Serial / esptool-js into advice for the user. */
export function explainError(e: unknown): FlasherError {
    if (e instanceof FlasherError) return e;
    const text = String((e as Error)?.message || e);
    const name = (e as Error)?.name || "";
    if (name === "NotFoundError" || /No port selected/i.test(text)) {
        if (/USB serial device/.test(text)) return new FlasherError(text, "connect");       // WebUSB message with Android hints
        return new FlasherError("No port was selected. Plug in the board, press the button again and choose the port (CH9102 / USB serial).", "connect");
    }
    if (/Failed to open serial port|already open|InvalidStateError|NetworkError|port is already/i.test(text) || name === "InvalidStateError" || name === "NetworkError") {
        return new FlasherError("The serial port could not be opened. Another program or browser tab is probably using it (Arduino IDE, a serial monitor, another ESPBlocks tab): close it, or unplug and replug the board.", "busy");
    }
    if (/Failed to connect|Timed out waiting for packet|No serial data received|Wrong boot mode|Sync/i.test(text)) {
        return new FlasherError("The board did not answer. Check the USB cable (it must carry data), install the CH9102 USB driver (Windows / macOS) and try again; " +
            "if it still fails hold the BOOT button while pressing Connect.", "connect");
    }
    return new FlasherError(text, "other");
}

/** Throws a cancel error when requested. */
function checkCancel(req: FlashRequest): void {
    if (req.isCancelled()) throw new FlasherError("Cancelled.", "cancelled");
}

/** Runs the complete flashing procedure. Always disconnects the transport. */
export async function runFlash(req: FlashRequest): Promise<FlashResult> {
    const terminal = { clean() { }, writeLine: (s: string) => req.onLog(s), write: (s: string) => req.onLog(s) };
    let transport: TransportLike | null = null;
    try {
        req.onStage("connect", "Connecting to the board ...");
        transport = new req.esptool.Transport(req.port, false);
        const loader = new req.esptool.ESPLoader({ transport, baudrate: req.baudrate, romBaudrate: 115200, terminal });
        const chip = await loader.main();
        req.onLog("Chip: " + chip);
        let firmware: FirmwareImage;
        try {
            firmware = await req.resolveFirmware(loader.chip.CHIP_NAME);    // wrong chip / bad hash: nothing was changed yet
        } catch (e) {
            if (e instanceof FlasherError) throw e;
            throw new FlasherError((e as Error).message, "chip");
        }
        req.onLog(`Firmware: ${firmware.label}`);
        const flashSize = (await loader.detectFlashSize()) || "4MB";
        req.onLog("Flash size: " + flashSize);
        checkCancel(req);

        if (req.backup) {
            req.onStage("backup", `Reading the whole flash (${flashSize}) ...`);
            const dump = await loader.readFlash(0, flashSizeBytes(flashSize), (_p, done, total) => {
                checkCancel(req);
                req.onProgress(total ? done / total : 0);
            });
            req.onBackup(dump, chip);
        }
        checkCancel(req);       // a Cancel during the last backup packet must not start the erase

        req.onStage("erase", "Erasing and writing " + firmware.label + " ...");
        req.onProgress(0);
        await loader.writeFlash({
            fileArray: [{ data: firmware.data, address: firmware.offset }],
            flashMode: "keep", flashFreq: "keep", flashSize: "keep",
            eraseAll: true, compress: true,                         // whole chip erased first; MD5 check is done by esptool-js
            reportProgress: (_i, written, total) => {
                req.onStage("write", "Writing and verifying " + firmware.label + " ...");
                checkCancel(req);
                req.onProgress(total ? written / total : 0);
            }
        });

        req.onStage("reset", "Restarting the board ...");
        await loader.after("hard_reset");
        req.onStage("done", "MicroPython was flashed and verified.");
        return { chip, flashSize, backedUp: req.backup };
    } catch (e) {
        throw explainError(e);
    } finally {
        if (transport) { try { await transport.disconnect(); } catch (e) { /* port already gone */ } }
    }
}
