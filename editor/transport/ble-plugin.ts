// ble-plugin.ts - Bluetooth LE as a transport plugin (task 203): PIN login, the browser's device chooser,
// reconnect after the restart. Behaviour is the one of the Bluetooth upload before the framework existed.

import { PinStore } from "../ble/pin-store";
import { BleError } from "../upload/protocol-link";
import { BleFileStore, authenticate } from "../ble/blestore";
import { BleLink, BluetoothDeviceLike, BluetoothLike, requestBoard } from "../ble/bletransport";
import { describeBleSupport } from "../ble/ble-ui";
import { boardHasBle } from "./board-transports";
import { LinkConnection } from "./link-connection";
import { DeviceStore, isFactoryId } from "../devices/device-store";
import { checkBoardId } from "../devices/identity";
import { BOARD_TITLES } from "../devices/board-titles";
import { Availability, Connection, Env, ProbeResult, TargetEntry, TransportPlugin, TransportUi } from "./registry";

/** What the plugin needs from the editor. */
export interface BlePluginHost {
    pins: PinStore;
    /** The device list: the HELLO reply (name, runtime version, factory id) is recorded there (task 224). */
    devices?: DeviceStore;
}

/** How long a probe (Add device) waits for each step of the Bluetooth connection. */
const PROBE_TIMEOUT_MS = 15000;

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
        /**
         * Add device (task 239): the browser's chooser (the first await, so the user's tap still counts), a short connection, the
         * HELLO (needs no PIN) and disconnect. Nothing is written. The device handle is remembered for the next upload.
         */
        async probe(env: Env): Promise<ProbeResult> {
            const device = await requestBoard(env.nav.bluetooth as BluetoothLike);
            const link = new BleLink(device, PROBE_TIMEOUT_MS);
            try {
                await link.connect();
                const hello = await link.sayHello();
                const id = isFactoryId(hello.boardId) ? hello.boardId : "";
                for (const [k, v] of known) if (v === device) known.delete(k);
                if (id) known.set(id, device); else if (device.name) known.set("name:" + device.name, device);
                return { id, bleName: link.name, boardTitle: BOARD_TITLES[hello.board] || "", fw: hello.runtimeVersion || "" };
            } finally {
                link.disconnect();
            }
        },
        async open(env: Env, target: TargetEntry | null, ui: TransportUi): Promise<Connection> {
            const bt = (env.nav.bluetooth as BluetoothLike);
            const data = target?.data as { name?: string } | undefined;
            const wanted = data?.name;
            const expectedId = target && isFactoryId(target.id) ? target.id : "";
            // handles are remembered by the board's id (verified by its HELLO), or by name until the id is known
            const handle = (expectedId && known.get(expectedId)) || (wanted && known.get("name:" + wanted)) || null;
            if (handle) lastDevice = handle;
            else if (wanted) {
                // a board chosen in the device list: the browser's chooser is the only way to reach it, and must pick that board
                const chosen = await requestBoard(bt);
                if (chosen.name !== wanted) throw new BleError(`You chose ${chosen.name || "another device"}, but this upload is for ${wanted}.`);
                lastDevice = chosen;
            } else lastDevice = lastDevice || await requestBoard(bt);
            const device = lastDevice;
            const link = new BleLink(device);
            await link.connect();
            // the HELLO needs no login: it names the runtime and (new runtimes) the chip id the list merges on
            const hello = await link.sayHello();
            const reported = isFactoryId(hello.boardId) ? hello.boardId : "";
            if (expectedId) {
                try {
                    await checkBoardId({ expectedId, expectedLabel: target!.label, reported, store: host.devices, confirm: ui.confirm, what: "Bluetooth device" });
                } catch (e) {
                    link.disconnect();
                    for (const [k, v] of known) if (v === device) known.delete(k);     // never reuse this handle for that board
                    if (lastDevice === device) lastDevice = null;
                    throw e;
                }
            }
            for (const [k, v] of known) if (v === device) known.delete(k);
            if (reported) known.set(reported, device); else if (device.name) known.set("name:" + device.name, device);
            if (host.devices) {
                host.devices.observe({ transport: "ble", id: reported || undefined, bleName: link.name, fw: hello.runtimeVersion,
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
