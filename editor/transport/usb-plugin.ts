// usb-plugin.ts - USB (Web Serial, MicroPython raw REPL) as a transport plugin. The behaviour is the one of the
// Download button before the framework existed: one serial connection shared with the flasher, the raw REPL for the
// upload, a soft reset afterwards and the board's own console.

import { noSerialReason, serialKind } from "../usbserial/serial-api";
import { RawRepl } from "../webserial/rawrepl";
import { SerialTransport } from "../webserial/transport";
import { RawReplFileStore, readBoardId, readBoardInfo } from "../upload/filestore";
import { titleOfBoard } from "../devices/board-titles";
import { checkBoardId } from "../devices/identity";
import { DeviceStore, isFactoryId } from "../devices/device-store";
import { Availability, Connection, ConsoleSink, Env, ProbeResult, TargetEntry, TransportPlugin, TransportUi } from "./registry";

/** What the plugin needs from the editor (the connection and console panel are shared with the flasher). */
export interface UsbHost {
    /**
     * Opens (or reuses) the serial connection and shows the console. `portKey` (a device list entry's port, see
     * devices/presence.ts usbPortKeys) selects that port when it is plugged in; without it the usual chooser logic applies.
     */
    connect(portKey?: string): Promise<SerialTransport>;
    /** Key of the port of the open connection (null when unknown). */
    portKey(): string | null;
    /** The device list: the board's id is recorded when the raw REPL is entered (task 224). */
    devices?: DeviceStore;
    /** Directory prefix for uploaded files ("" on a real board). */
    uploadRoot(): string;
    /** Console panel callbacks of the open connection. */
    consoleSink(): ConsoleSink;
    /** Closes the serial connection and the console. */
    disconnect(): Promise<void>;
    /** True while a serial connection is open (a probe then leaves it open). Missing = closed. */
    isOpen?(): boolean;
}

/** The port answers, but there is no MicroPython on it (blank flash, another firmware, a radio stick): nothing was added. */
export class NoMicroPythonError extends Error {
    constructor() {
        super("No MicroPython found on this port. If the board is new or empty, install the runtime first (Flash / install runtime).");
        this.name = "NoMicroPythonError";
    }
}

/** The USB plugin. */
export function usbPlugin(host: UsbHost): TransportPlugin {
    return {
        id: "usb",
        label: "USB cable",
        availability(env: Env): Availability {
            return serialKind(env.nav) ? { state: "ready" } : { state: "unavailable", reason: noSerialReason(env.nav) };
        },
        /**
         * Add device (task 239): opens (or reuses) the connection, enters the raw REPL, reads id / board / runtime version in one
         * exec and leaves the REPL again. Writes nothing; a running program is interrupted by the raw REPL (like Download does) and
         * stays stopped. A connection the editor already had stays open, a connection made for the probe is closed.
         */
        async probe(): Promise<ProbeResult> {
            const wasOpen = !!host.isOpen?.();
            const t = await host.connect();
            const repl = new RawRepl(t);
            try {
                try {
                    await repl.enter();
                } catch (e) {
                    throw new NoMicroPythonError();
                }
                const info = await readBoardInfo(repl, host.uploadRoot());
                await repl.leave();
                if (!info) throw new NoMicroPythonError();
                const portKey = host.portKey();
                return { id: info.id, boardTitle: titleOfBoard(info.board), fw: info.fw, data: portKey ? { portKey } : undefined };
            } finally {
                repl.detach();
                if (wasOpen) t.setDataHandler(d => host.consoleSink().data(d));    // the editor's console keeps working
                else await host.disconnect();
            }
        },
        async open(_env: Env, target?: TargetEntry | null, ui?: TransportUi): Promise<Connection> {
            const wanted = (target?.data as { portKey?: string } | undefined)?.portKey;
            const t = await host.connect(wanted);
            const repl = new RawRepl(t);
            const store = new RawReplFileStore(repl);
            const portKey = host.portKey();
            const expected = target && isFactoryId(target.id) ? target.id : "";
            if (expected) {
                // a board chosen in the device list: the cable must lead to THAT board (port indexes shift, review B1) - checked before anything is written
                try {
                    await verifyCable(repl, t, host, expected, target!.label, ui, portKey);
                } catch (e) {
                    await host.disconnect();
                    throw e;
                }
            } else if (host.devices) {
                // no target: the id read from the board ties this port to the device (one USB cable = one board, whatever its name)
                store.onBoardId = id => {
                    host.devices!.observe({ transport: "usb", id, data: portKey ? { portKey } : undefined });
                    if (portKey) host.devices!.learnUsbPort(portKey, id);
                };
            }
            const conn: Connection = {
                id: "usb",
                label: "USB cable",
                store,
                ownsConsole: true,
                uploadRoot: host.uploadRoot(),
                alive: () => true,
                attachConsole: () => { /* the editor's USB console panel is created by host.connect() */ },
                stopProgram: () => t.write(new Uint8Array([0x03, 0x03])),
                resetBoard: async () => { if (t.hardReset) await t.hardReset(); },
                async afterUpload() {
                    repl.detach();
                    const sink = host.consoleSink();
                    t.setDataHandler(d => sink.data(d));       // console takes over the stream
                    await repl.softReset();                      // runs main.py -> the program
                    sink.status("Board console (running)");
                },
                close: () => host.disconnect()
            };
            return conn;
        }
    };
}

/**
 * Reads the board's factory id over the raw REPL and compares it with the list entry; leaves the REPL again so the console
 * keeps working. Records the verified port in the list. Throws BoardMismatchError (nothing written) on a different board.
 */
async function verifyCable(repl: RawRepl, t: SerialTransport, host: UsbHost, expected: string, label: string, ui: TransportUi | undefined, portKey: string | null): Promise<void> {
    await repl.enter();
    const reported = await readBoardId(repl);
    await repl.leave();
    repl.detach();
    t.setDataHandler(d => host.consoleSink().data(d));         // the board's console continues (the program was interrupted)
    await checkBoardId({ expectedId: expected, expectedLabel: label, reported, store: host.devices, confirm: ui?.confirm, what: "USB cable" });
    if (reported && host.devices) {
        host.devices.observe({ transport: "usb", id: reported, data: portKey ? { portKey } : undefined });
        if (portKey) host.devices.learnUsbPort(portKey, reported);
    }
}
