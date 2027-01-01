// uploader.ts - puts the runtime library and a program onto the board (over any FileStore).
//
// Layout on the board (relative to `root`, which is "" on a real board):
//   /lib/espbits/...      runtime library, rewritten only when /lib/espbits/VERSION differs
//   /program.py           the user program (generated Python plus a one-line header)
//   /main.py              tiny launcher: import espbits.boot; run()
// After the transfer the board is reset (soft over USB by the caller, hard after the Bluetooth upload)
// so that main.py starts the program.

import { RawRepl } from "./rawrepl";
import { FileStore, RawReplFileStore } from "../upload/filestore";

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

/** True for the launcher this editor writes (any version: it only imports espbits.boot and calls run()). */
export function isLauncher(text: string): boolean {
    const lines = text.split("\n").map(l => l.replace(/#.*$/, "").trim()).filter(l => l);
    return lines.length >= 1 && lines.length <= 3 && lines.some(l => /^import\s+espbits\.boot(\s+as\s+\w+)?$|^from\s+espbits\s+import\s+boot/.test(l)) && lines.some(l => /^\w+\.run\(\)$/.test(l));
}

/** True for a main.py that does nothing (empty or only comments / blank lines): nothing of the user's to keep. */
export function isEmptyMain(text: string): boolean {
    return text.split("\n").every(l => l.trim() === "" || l.trim().startsWith("#"));
}

/**
 * A runtime install that stopped: `writing` tells whether anything on the board was changed before it failed; `complete` that all
 * files had been written and verified (only the restart failed).
 */
export class RuntimeInstallError extends Error {
    constructor(message: string, public readonly writing: boolean, public readonly complete = false) {
        super(message);
        this.name = "RuntimeInstallError";
    }
}

/** Progress callback text for the UI. */
export type Log = (message: string) => void;

/** Path of the Bluetooth switch file on the board (written over USB only). */
export const BLE_CONFIG_PATH = "/ble.json";
/** Path of the ESP-NOW upload switch file (target boards; holds the master key, written over USB only). */
export const ESPNOW_CONFIG_PATH = "/espnow.json";
/** Path of the radio stick switch file (a board with this file relays between USB and ESP-NOW). */
export const BRIDGE_CONFIG_PATH = "/bridge.json";
/** Path of the MQTT upload switch file (WiFi password, broker, master key; written over USB only). */
export const MQTT_CONFIG_PATH = "/mqtt.json";

/**
 * Uploads runtime and program through a FileStore (raw REPL over USB or the Bluetooth protocol).
 * A RawRepl passed directly is wrapped, so existing USB callers keep working unchanged.
 */
export class Uploader {
    private store: FileStore;
    /** True once this uploader changed anything on the board (tells "nothing was changed" from "the runtime is incomplete"). */
    hasWritten = false;

    constructor(target: RawRepl | FileStore, private root = "", private log: Log = () => { }) {
        this.store = target instanceof RawRepl ? new RawReplFileStore(target) : target;
    }

    /**
     * Installs the runtime when the board has another version. Returns true if files were written.
     * `beforeVersion` runs after all runtime files and before VERSION, which stays the LAST write: an interrupted install never
     * looks current and is offered again.
     */
    async installRuntime(bundle: RuntimeBundle, beforeVersion?: () => Promise<void>): Promise<boolean> {
        const lib = this.root + "/lib/espbits";
        if ((await this.store.readText(lib + "/VERSION")) === bundle.version) {
            this.log("runtime is up to date");
            return false;
        }
        this.log("installing runtime library ...");
        this.hasWritten = true;
        await this.store.mkdirs(lib + "/boards");
        for (const rel of Object.keys(bundle.files)) {
            this.log(`  ${rel}`);
            await this.store.putText(`${lib}/${rel}`, bundle.files[rel]);
        }
        if (beforeVersion) await beforeVersion();
        // VERSION last: an interrupted transfer is repeated on the next upload
        await this.store.putText(lib + "/VERSION", bundle.version);
        return true;
    }

    /** Writes /program.py and /main.py. */
    async installProgram(python: string, board: string): Promise<void> {
        this.log("writing program ...");
        await this.store.putText(this.root + "/program.py", programHeader(board) + python);
        await this.store.putText(this.root + "/main.py", MAIN_PY);
    }

    /** Makes sure the board can boot into the runtime: /main.py, and an empty program when there is none yet. */
    async installBootstrap(board: string): Promise<void> {
        this.hasWritten = true;
        await this.store.putText(this.root + "/main.py", MAIN_PY);
        if ((await this.store.readText(this.root + "/program.py")) === null) {
            await this.store.putText(this.root + "/program.py", programHeader(board) + "pass\n");
        }
    }

    /**
     * Runtime-only install (no flash, no program): makes the runtime bootable and keeps everything the user has. Order: back up a
     * foreign /main.py (nothing is written when that fails), runtime files, launcher, an empty /program.py when there is none, and
     * VERSION last. Returns the backup path of a foreign /main.py or null. The normal upload() does NOT do this: it overwrites /main.py.
     */
    async installRuntimeKeepingFiles(bundle: RuntimeBundle, board: string): Promise<{ backup: string | null }> {
        const backup = await this.backupForeignMain();
        const bootable = async () => { await this.installBootstrap(board); };
        if (!(await this.installRuntime(bundle, bootable))) await bootable();
        return { backup };
    }

    /** Copies a /main.py that is neither our launcher nor empty to a free /main_backup[N].py (verified). Returns the path or null. */
    private async backupForeignMain(): Promise<string | null> {
        const path = this.root + "/main.py";
        const exists = this.store.exists ? await this.store.exists(path) : (await this.store.readText(path)) !== null;
        if (!exists) return null;
        const text = await this.store.readText(path);
        if (text === null) throw new Error("/main.py exists but cannot be read, so it cannot be backed up");
        if (isLauncher(text) || isEmptyMain(text)) return null;
        let name = "/main_backup.py";
        for (let n = 2; this.store.exists ? await this.store.exists(this.root + name) : (await this.store.readText(this.root + name)) !== null; n++) name = `/main_backup${n}.py`;
        this.log(`keeping your main.py as ${name}`);
        this.hasWritten = true;
        await this.store.putText(this.root + name, text);
        if ((await this.store.readText(this.root + name)) !== text) throw new Error(`the backup ${name} could not be verified`);
        return name;
    }

    /** Writes /ble.json (enables Bluetooth upload; USB only, the board refuses it over Bluetooth). */
    async installBleConfig(json: string): Promise<void> {
        this.log("enabling Bluetooth upload ...");
        await this.store.putText(this.root + BLE_CONFIG_PATH, json);
    }

    /** Deletes /ble.json (disables Bluetooth upload; USB only). */
    async removeBleConfig(): Promise<void> {
        if (!this.store.remove) throw new Error("this connection cannot change the Bluetooth setting");
        await this.store.remove(this.root + BLE_CONFIG_PATH);
    }

    /** Writes /espnow.json (enables ESP-NOW upload on a board; USB only, the board refuses it over the radio). */
    async installEspnowConfig(json: string): Promise<void> {
        this.log("enabling radio (ESP-NOW) upload ...");
        await this.store.putText(this.root + ESPNOW_CONFIG_PATH, json);
    }

    /** Deletes /espnow.json (disables ESP-NOW upload; USB only). */
    async removeEspnowConfig(): Promise<void> {
        await this.remove(ESPNOW_CONFIG_PATH);
    }

    /** Writes /bridge.json (the board becomes a radio stick after the next restart; USB only). */
    async installBridgeConfig(json: string): Promise<void> {
        this.log("making this board a radio stick ...");
        await this.store.putText(this.root + BRIDGE_CONFIG_PATH, json);
    }

    /** Deletes /bridge.json (the board runs programs again; USB only). */
    async removeBridgeConfig(): Promise<void> {
        await this.remove(BRIDGE_CONFIG_PATH);
    }

    /** Writes /mqtt.json (enables upload over a WiFi network and an MQTT broker; USB only, the board refuses it over any radio). */
    async installMqttConfig(json: string): Promise<void> {
        this.log("enabling WiFi (MQTT) upload ...");
        await this.store.putText(this.root + MQTT_CONFIG_PATH, json);
    }

    /** Deletes /mqtt.json (disables MQTT upload and forgets the WiFi password; USB only). */
    async removeMqttConfig(): Promise<void> {
        await this.remove(MQTT_CONFIG_PATH);
    }

    private async remove(path: string): Promise<void> {
        if (!this.store.remove) throw new Error("this connection cannot change the wireless settings");
        await this.store.remove(this.root + path);
    }

    /** Runs `work` between begin() and finish(); a failure aborts without finishing. */
    async session(work: () => Promise<void>): Promise<void> {
        await this.store.begin();
        try {
            await work();
        } catch (e) {
            await this.abortQuietly();
            throw e;
        }
        try {
            await this.store.finish();
        } catch (e) {
            await this.abortQuietly();                 // a dead link must not stay "alive": the next upload opens a new one
            throw e;
        }
    }

    /** abort() for the error path: a failing abort must never replace the error that led here. */
    private async abortQuietly(): Promise<void> {
        try { await this.store.abort(); } catch (e) { /* the original error is the one to report */ }
    }

    /** Full upload: begin, runtime, program, optional Bluetooth switch file, finish. The caller restarts the board afterwards (USB). */
    async upload(python: string, board: string, bundle: RuntimeBundle, bleConfig?: string): Promise<void> {
        await this.session(async () => {
            await this.installRuntime(bundle);
            await this.installProgram(python, board);
            if (bleConfig) await this.installBleConfig(bleConfig);
        });
    }
}
