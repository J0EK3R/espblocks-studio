// filestore.ts - the file operations the Uploader needs, independent of the connection type.
//
// `RawReplFileStore` (USB, MicroPython raw REPL) keeps the behaviour of the original uploader; the Bluetooth
// implementation (editor/ble/blestore.ts) speaks the protocol of docs/ble-protocol.md. The Uploader's
// logic - runtime version check, diff by content, VERSION written last - is shared.

import { RawRepl } from "../webserial/rawrepl";
import { sha256Hex } from "../webserial/hash";

/** A place the Uploader can put files on. */
export interface FileStore {
    /** Prepares the board: raw REPL entered (USB) or authenticated and program stopped (Bluetooth). */
    begin(): Promise<void>;
    /** Creates a directory and its parents. */
    mkdirs(path: string): Promise<void>;
    /** Reads a (small, text) file; null when it does not exist. */
    readText(path: string): Promise<string | null>;
    /** Writes text unless the board already has exactly this content. Returns true when written. */
    putText(path: string, text: string): Promise<boolean>;
    /** Deletes a file (USB only); optional. */
    remove?(path: string): Promise<void>;
    /** Ends a successful upload (USB: leave the raw REPL; Bluetooth: board restarts). */
    finish(): Promise<void>;
    /** Ends a failed upload without restarting the board. */
    abort(): Promise<void>;
}

const enc = new TextEncoder();

/** File store over a raw REPL session (Web Serial). */
export class RawReplFileStore implements FileStore {
    /** Called once per session with the chip's factory id (12 hex digits) when the board could tell it (device list, task 224). */
    onBoardId?: (id: string) => void;

    constructor(public readonly repl: RawRepl) { }

    async begin(): Promise<void> {
        await this.repl.enter();
        if (this.onBoardId) await this.identify(this.onBoardId);
    }

    /** Asks the board for `machine.unique_id()`; a board or port that cannot answer is simply not identified. */
    private async identify(report: (id: string) => void): Promise<void> {
        try {
            const r = await this.repl.exec('import machine,sys\nsys.stdout.write("".join("%02x" % b for b in machine.unique_id()))');
            if (/^[0-9a-f]{12}$/.test(r.stdout.trim())) report(r.stdout.trim());
        } catch (e) { /* no machine.unique_id (a test interpreter): nothing to report */ }
    }

    async mkdirs(path: string): Promise<void> {
        const parts = path.split("/").filter(p => p);
        let cur = "";
        for (const p of parts) {
            cur += "/" + p;
            await this.repl.exec(`import os\ntry:\n    os.mkdir(${JSON.stringify(cur)})\nexcept OSError:\n    pass`);
        }
    }

    async readText(path: string): Promise<string | null> {
        try {
            const r = await this.repl.exec(`import sys\nsys.stdout.write(open(${JSON.stringify(path)}).read())`);
            return r.stdout;
        } catch (e) {
            return null;
        }
    }

    async putText(path: string, text: string): Promise<boolean> {
        if ((await this.readText(path)) === text) return false;
        const bytes = enc.encode(text);
        await this.repl.writeFile(path, bytes, await sha256Hex(bytes));
        return true;
    }

    async remove(path: string): Promise<void> {
        await this.repl.exec(`import os\ntry:\n    os.remove(${JSON.stringify(path)})\nexcept OSError:\n    pass`);
    }

    async finish(): Promise<void> {
        await this.repl.leave();
    }

    async abort(): Promise<void> {
        await this.repl.leave();
    }
}
