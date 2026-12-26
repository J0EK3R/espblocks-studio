// uploader.ts - puts the runtime library and a program onto the board.
//
// Layout on the board (relative to `root`, which is "" on a real board):
//   /lib/espbits/...      runtime library, rewritten only when /lib/espbits/VERSION differs
//   /program.py           the user program (generated Python plus a one-line header)
//   /main.py              tiny launcher: import espbits.boot; run()
// After the transfer the board is soft-reset so that main.py starts the program.

import { RawRepl } from "./rawrepl";
import { sha256Hex } from "./hash";

/** The runtime files as embedded into the editor (see scripts/build-runtime-bundle.js). */
export interface RuntimeBundle {
    /** Hash over all files; stored on the board in VERSION. */
    version: string;
    /** path relative to /lib/espbits (e.g. "boot.py", "boards/iotbit.py") -> source text */
    files: { [path: string]: string };
}

/** Content of /main.py. */
export const MAIN_PY = "import espbits.boot as boot\nboot.run()\n";

/** Header added in front of the generated Python: imports the API and selects the board. */
export function programHeader(board: string): string {
    return `from espbits.api import *\nuse_board(${JSON.stringify(board)})\n`;
}

/** Progress callback text for the UI. */
export type Log = (message: string) => void;

const enc = new TextEncoder();

/**
 * Uploads runtime and program through an entered RawRepl session.
 */
export class Uploader {
    constructor(private repl: RawRepl, private root = "", private log: Log = () => { }) { }

    /** Creates a directory (and parents) when missing. */
    private async mkdirs(path: string): Promise<void> {
        const parts = path.split("/").filter(p => p);
        let cur = path.startsWith("/") ? "" : "";
        for (const p of parts) {
            cur += "/" + p;
            await this.repl.exec(`import os\ntry:\n    os.mkdir(${JSON.stringify(cur)})\nexcept OSError:\n    pass`);
        }
    }

    /** Reads a text file from the board; null when it does not exist. */
    private async readText(path: string): Promise<string | null> {
        try {
            const r = await this.repl.exec(`import sys\nsys.stdout.write(open(${JSON.stringify(path)}).read())`);
            return r.stdout;
        } catch (e) {
            return null;
        }
    }

    /** Writes text if it differs from what is on the board. Returns true when written. */
    private async putText(path: string, text: string): Promise<boolean> {
        if ((await this.readText(path)) === text) return false;
        const bytes = enc.encode(text);
        await this.repl.writeFile(path, bytes, await sha256Hex(bytes));
        return true;
    }

    /**
     * Installs the runtime when the board has another version. Returns true if files were written.
     */
    async installRuntime(bundle: RuntimeBundle): Promise<boolean> {
        const lib = this.root + "/lib/espbits";
        if ((await this.readText(lib + "/VERSION")) === bundle.version) {
            this.log("runtime is up to date");
            return false;
        }
        this.log("installing runtime library ...");
        await this.mkdirs(lib + "/boards");
        for (const rel of Object.keys(bundle.files)) {
            this.log(`  ${rel}`);
            await this.putText(`${lib}/${rel}`, bundle.files[rel]);
        }
        // VERSION last: an interrupted transfer is repeated on the next upload
        await this.putText(lib + "/VERSION", bundle.version);
        return true;
    }

    /** Writes /program.py and /main.py. */
    async installProgram(python: string, board: string): Promise<void> {
        this.log("writing program ...");
        await this.putText(this.root + "/program.py", programHeader(board) + python);
        await this.putText(this.root + "/main.py", MAIN_PY);
    }

    /** Full upload: enter raw REPL, runtime, program, leave. The caller resets the board afterwards. */
    async upload(python: string, board: string, bundle: RuntimeBundle): Promise<void> {
        await this.repl.enter();
        try {
            await this.installRuntime(bundle);
            await this.installProgram(python, board);
        } finally {
            await this.repl.leave();
        }
    }
}
