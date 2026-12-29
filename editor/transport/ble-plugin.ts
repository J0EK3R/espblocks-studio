// ble-plugin.ts - Bluetooth LE as a transport plugin (task 203): PIN login, the browser's device chooser,
// reconnect after the restart. Behaviour is the one of the Bluetooth upload before the framework existed.

import { PinStore } from "../ble/pin-store";
import { BleError } from "../upload/protocol-link";
import { BleFileStore, authenticate } from "../ble/blestore";
import { BleLink, BluetoothDeviceLike, BluetoothLike, requestBoard } from "../ble/bletransport";
import { describeBleSupport } from "../ble/ble-ui";
import { boardHasBle } from "./board-transports";
import { LinkConnection } from "./link-connection";
import { DeviceStore } from "../devices/device-store";
import { Availability, Connection, Env, TargetEntry, TransportPlugin, TransportUi } from "./registry";

/** What the plugin needs from the editor. */
export interface BlePluginHost {
    pins: PinStore;
    /** The device list: the HELLO reply (name, runtime version, factory id) is recorded there (task 224). */
    devices?: DeviceStore;
}

/** Board table name -> the name shown in the list. */
const BOARD_TITLES: { [board: string]: string } = { iotbit: "iot:bit", matrixbit: "Matrix-bit", webbitv2: "Web-bit V2", foxbit: "Fox:bit" };

/** The Bluetooth plugin. */
export function blePlugin(host: BlePluginHost): TransportPlugin {
    /** The device of the last connection: the same board is not asked for again (no second browser chooser). */
    let lastDevice: BluetoothDeviceLike | null = null;
    /** Devices the browser already gave us, by name: a board of the device list is not asked for twice. */
    const known = new Map<string, BluetoothDeviceLike>();
    return {
        id: "ble",
        label: "Bluetooth",
        availability(env: Env): Availability {
            const support = describeBleSupport(boardHasBle(env.board), env.boardTitle, env.nav);
            const configured = host.pins.hasAny();
            if (!support.ok) return { state: "unavailable", reason: support.reason, configured };
            if (!configured) return { state: "needs-setup", reason: "Not set up yet: use the Bluetooth button once over USB." };
            return { state: "ready", configured };
        },
        async open(env: Env, target: TargetEntry | null, ui: TransportUi): Promise<Connection> {
            const bt = (env.nav.bluetooth as BluetoothLike);
            const wanted = (target?.data as { name?: string } | undefined)?.name;
            if (wanted && known.has(wanted)) lastDevice = known.get(wanted)!;
            else if (wanted) {
                // a board chosen in the device list: the browser's chooser is the only way to reach it, and must pick that board
                const chosen = await requestBoard(bt);
                if (chosen.name !== wanted) throw new BleError(`You chose ${chosen.name || "another device"}, but this upload is for ${wanted}.`);
                lastDevice = chosen;
            } else lastDevice = lastDevice || await requestBoard(bt);
            if (lastDevice.name) known.set(lastDevice.name, lastDevice);
            const link = new BleLink(lastDevice);
            await link.connect();
            if (host.devices) {
                // the HELLO needs no login: it names the runtime and (new runtimes) the chip id the list merges on
                const hello = await link.sayHello();
                host.devices.observe({ transport: "ble", id: hello.boardId || undefined, bleName: link.name, fw: hello.runtimeVersion,
                    boardTitle: BOARD_TITLES[hello.board], online: null });
            }
            const store = new BleFileStore(link, (name, wrong) => ui.askPin(name, wrong), () => host.pins.get(link.name));
            store.onProgress = m => ui.log(m);
            store.onAccepted = pin => host.pins.set(link.name, pin);       // remembered as soon as the board accepted it
            const conn = new LinkConnection("ble", "Bluetooth: " + link.name, link, store, async l => {
                const pin = await authenticate(l, (name, wrong) => ui.askPin(name, wrong), host.pins.get(l.name));
                host.pins.set(l.name, pin);
            });
            return conn;
        }
    };
}
