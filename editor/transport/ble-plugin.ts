// ble-plugin.ts - Bluetooth LE as a transport plugin (task 203): PIN login, the browser's device chooser,
// reconnect after the restart. Behaviour is the one of the Bluetooth upload before the framework existed.

import { PinStore } from "../ble/pin-store";
import { BleFileStore, authenticate } from "../ble/blestore";
import { BleLink, BluetoothDeviceLike, BluetoothLike, requestBoard } from "../ble/bletransport";
import { describeBleSupport } from "../ble/ble-ui";
import { boardHasBle } from "./board-transports";
import { LinkConnection } from "./link-connection";
import { Availability, Connection, Env, TargetEntry, TransportPlugin, TransportUi } from "./registry";

/** What the plugin needs from the editor. */
export interface BlePluginHost {
    pins: PinStore;
}

/** The Bluetooth plugin. */
export function blePlugin(host: BlePluginHost): TransportPlugin {
    /** The device of the last connection: the same board is not asked for again (no second browser chooser). */
    let lastDevice: BluetoothDeviceLike | null = null;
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
        async open(env: Env, _target: TargetEntry | null, ui: TransportUi): Promise<Connection> {
            const bt = (env.nav.bluetooth as BluetoothLike);
            lastDevice = lastDevice || await requestBoard(bt);
            const link = new BleLink(lastDevice);
            await link.connect();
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
