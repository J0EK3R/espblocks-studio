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
    /** True when the path exists (also when its content cannot be read as text); optional, USB only. */
    exists?(path: string): Promise<boolean>;
    /** Deletes a file (USB only); optional. */
    remove?(path: string): Promise<void>;
    /** Ends a successful upload (USB: leave the raw REPL; Bluetooth: board restarts). */
    finish(): Promise<void>;
    /** Ends a failed upload without restarting the board. */
    abort(): Promise<void>;
}

const enc = new TextEncoder();

/** The chip's factory id (12 lower case hex digits) read over an open raw REPL, or null when the board cannot tell. */
export async function readBoardId(repl: RawRepl): Promise<string | null> {
    try {
        const r = await repl.exec('import machine,sys\nsys.stdout.write("".join("%02x" % b for b in machine.unique_id()))');
        return /^[0-9a-f]{12}$/.test(r.stdout.trim()) ? r.stdout.trim() : null;
    } catch (e) {
        return null;                                    // no machine.unique_id (a test interpreter): nothing to report
    }
}

/** What a board tells about itself over an open raw REPL (Add device, task 239). */
export interface BoardInfo {
    /** Factory id (12 hex digits). */
    id: string;
    /** Board table name from the `use_board("...")` line of /program.py ("" when there is no program yet). */
    board: string;
    /** Runtime version from /lib/espbits/VERSION ("" when no runtime is installed). */
    fw: string;
}

/** Python run on the board: three lines (id, board, runtime version); a missing file gives an empty line. `root` is "" on a real board. */
export function boardInfoCode(root: string): string {
    return [
        "import machine,sys",
        "def _r(p):",
        "    try:",
        "        return open(p).read()",
        "    except OSError:",
        "        return ''",
        // the program header holds use_board("<board>"): only the first 300 characters are looked at
        `p=_r(${JSON.stringify(root + "/program.py")})[:300]`,
        "i=p.find('use_board(\"')",
        "b=p[i+11:p.find('\"',i+11)] if i>=0 else ''",
        `sys.stdout.write(''.join('%02x' % x for x in machine.unique_id())+'\\n'+b+'\\n'+_r(${JSON.stringify(root + "/lib/espbits/VERSION")}).strip())`
    ].join("\n");
}

/** Parses the output of BOARD_INFO_CODE; null when it does not start with a factory id (garbage, a test interpreter). */
export function parseBoardInfo(text: string): BoardInfo | null {
    const [id = "", board = "", fw = ""] = text.split("\n").map(l => l.trim());
    if (!/^[0-9a-f]{12}$/.test(id)) return null;
    return { id, board: /^[a-z0-9_]{1,24}$/.test(board) ? board : "", fw: /^[0-9a-f]{1,64}$/i.test(fw) ? fw : "" };
}

/**
 * Reads id, board type and runtime version in ONE raw REPL exec. A board without MicroPython never gets here (the REPL cannot be
 * entered); a MicroPython without `machine.unique_id` gives null.
 */
export async function readBoardInfo(repl: RawRepl, root = ""): Promise<BoardInfo | null> {
    try {
        return parseBoardInfo((await repl.exec(boardInfoCode(root))).stdout);
    } catch (e) {
        return null;
    }
}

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
        const id = await readBoardId(this.repl);
        if (id) report(id);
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

    async exists(path: string): Promise<boolean> {
        const r = await this.repl.exec(`import os,sys\ntry:\n    os.stat(${JSON.stringify(path)})\n    sys.stdout.write("1")\nexcept OSError:\n    sys.stdout.write("0")`);
        return r.stdout.trim() === "1";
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
