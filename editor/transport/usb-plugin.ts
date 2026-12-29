// usb-plugin.ts - USB (Web Serial, MicroPython raw REPL) as a transport plugin. The behaviour is the one of the
// Download button before the framework existed: one serial connection shared with the flasher, the raw REPL for the
// upload, a soft reset afterwards and the board's own console.

import { noSerialReason, serialKind } from "../usbserial/serial-api";
import { RawRepl } from "../webserial/rawrepl";
import { SerialTransport } from "../webserial/transport";
import { RawReplFileStore } from "../upload/filestore";
import { DeviceStore } from "../devices/device-store";
import { Availability, Connection, ConsoleSink, Env, TargetEntry, TransportPlugin } from "./registry";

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
}

/** The USB plugin. */
export function usbPlugin(host: UsbHost): TransportPlugin {
    return {
        id: "usb",
        label: "USB cable",
        availability(env: Env): Availability {
            return serialKind(env.nav) ? { state: "ready" } : { state: "unavailable", reason: noSerialReason(env.nav) };
        },
        async open(_env: Env, target?: TargetEntry | null): Promise<Connection> {
            const wanted = (target?.data as { portKey?: string } | undefined)?.portKey;
            const t = await host.connect(wanted);
            const repl = new RawRepl(t);
            const store = new RawReplFileStore(repl);
            const portKey = host.portKey();
            // the id read from the board ties this port to the device (one USB cable = one board, whatever its name)
            if (host.devices) store.onBoardId = id => {
                host.devices!.observe({ transport: "usb", id, data: portKey ? { portKey } : undefined });
                if (portKey) host.devices!.learnUsbPort(portKey, id);
            };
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
