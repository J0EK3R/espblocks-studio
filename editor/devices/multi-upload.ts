// multi-upload.ts - one program to several boards in one step (task 224, docs/devices.md).
//
// `runUploads` is independent of the editor's global connection and console: for every selected device it picks a transport,
// opens its own Connection through the transport plugin, runs the upload through the injected `upload` function, restarts
// the board and closes the connection again. Every device has its own state, so one failure never stops the others.
//
// Concurrency: every transport is a "lane". Lanes run at the same time (a WiFi board and a radio board upload in parallel).
// Inside a lane at most TRANSPORT_LIMITS[transport] devices run at once: WiFi/MQTT sessions are independent (4 at a time),
// the radio stick, the browser's Bluetooth chooser and a USB port serve one board at a time.
// A device that failed and has another transport that may work gets ONE more try over that transport.

import { Connection, Env, TargetEntry, TransportPlugin, TransportUi } from "../transport/registry";
import { Device, DeviceStore, TRANSPORT_NAMES, TRANSPORT_ORDER, TransportId } from "./device-store";

/** How many uploads of one transport may run at the same time. */
export const TRANSPORT_LIMITS: { [t in TransportId]: number } = { mqtt: 4, espnow: 1, ble: 1, usb: 1 };

/** Transports whose connection needs a user gesture (the browser's device / port chooser): one click per device. */
export const GESTURE_TRANSPORTS: TransportId[] = ["ble", "usb"];

/** Progress of one device. */
export type UploadStatus = "queued" | "waiting" | "connecting" | "uploading" | "restarting" | "done" | "failed";

/** State of one device in the dialog. */
export interface UploadState {
    deviceId: string;
    name: string;
    status: UploadStatus;
    /** Transport in use (or the one that was tried last). */
    transport: TransportId | null;
    /** Short line: the reason of a failure, or what happens now. */
    message: string;
    /** Everything the transport and the uploader said for this device. */
    log: string[];
    /** True when the first transport failed and the second one was tried. */
    retried: boolean;
}

/** One device to upload to. */
export interface UploadJob {
    device: Device;
    name: string;
    /** Transports to try, best first (the first is tried, the second is the single retry). */
    transports: TransportId[];
}

/** What runUploads needs from the editor (all of it is faked in the tests). */
export interface UploadDeps {
    plugin(id: TransportId): TransportPlugin | undefined;
    env(): Env;
    /** Writes runtime and program through the connection (the editor's Uploader). `log` receives the progress lines. */
    upload(conn: Connection, log: (line: string) => void): Promise<void>;
    /** Called on every state change (the dialog redraws). */
    onState(state: UploadState): void;
    /** Resolves when the user did the click the browser needs for this device (Bluetooth / USB chooser). Optional. */
    gesture?(job: UploadJob, transport: TransportId): Promise<void>;
    /** Asks for the PIN of a Bluetooth board. */
    askPin?(name: string, wrong: boolean): Promise<string | null>;
    /** Per device time limit in ms (default 5 minutes). */
    timeoutMs?: number;
    /** Overrides of TRANSPORT_LIMITS (tests). */
    limits?: Partial<{ [t in TransportId]: number }>;
}

/** The target entry a plugin needs to reach a device over a transport. */
export function targetFor(device: Device, transport: TransportId, name: string): TargetEntry {
    const info = device.transports[transport];
    const data: { [k: string]: string | number } = {};
    if (transport === "espnow") data.channel = Number(info?.data?.channel) || 1;       // a wrong channel is searched for once by the plugin
    if (transport === "ble" && info?.data?.name) data.name = String(info.data.name);
    if (transport === "usb" && info?.data?.portKey) data.portKey = String(info.data.portKey);
    return { id: device.id, label: name, data };
}

/** Jobs for the selected devices, with the transports to try (the registry's preference first, then the others that may work). */
export function buildJobs(store: DeviceStore, ids: string[]): UploadJob[] {
    const jobs: UploadJob[] = [];
    for (const id of ids) {
        const device = store.get(id);
        if (!device) continue;
        const first = store.bestTransport(device);
        const rest = TRANSPORT_ORDER.filter(t => t !== first && device.transports[t] && device.transports[t]!.online !== false);
        jobs.push({ device, name: store.displayName(device), transports: first ? [first, ...rest] : [] });
    }
    return jobs;
}

/** Applies a patch to one device's state (and tells the dialog unless `notify` is false); returns the state. */
type SetState = (j: UploadJob, patch: Partial<UploadState>, notify?: boolean) => UploadState;

/** Runs a promise with a time limit. */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)} s`)), ms); });
    return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

/** Text of an error for the dialog. */
function reason(e: unknown): string {
    return String((e as Error)?.message || e);
}

/** Uploads to every job. Resolves with the final state of every device when all are done or failed (never rejects). */
export async function runUploads(jobs: UploadJob[], deps: UploadDeps): Promise<UploadState[]> {
    const states = new Map<string, UploadState>();
    for (const j of jobs) {
        const s: UploadState = { deviceId: j.device.id, name: j.name, status: "queued", transport: j.transports[0] || null, message: "waiting", log: [], retried: false };
        states.set(j.device.id, s);
        deps.onState({ ...s });
    }
    // applies a patch to the device's state and tells the dialog (`notify` false = only read the state)
    const set = (j: UploadJob, patch: Partial<UploadState>, notify = true): UploadState => {
        const s = Object.assign(states.get(j.device.id)!, patch);
        if (notify) deps.onState({ ...s, log: [...s.log] });
        return s;
    };
    const failed: UploadJob[] = [];
    for (const j of jobs) if (!j.transports.length) set(j, { status: "failed", message: "no known way to reach this device (no transport has seen it)" });
    await pass(jobs.filter(j => j.transports.length), 0, deps, set, failed);
    // the second chance: failed devices that have another transport that may work
    const retry = failed.filter(j => j.transports.length > 1);
    for (const j of retry) set(j, { status: "queued", message: `retrying over ${TRANSPORT_NAMES[j.transports[1]]}`, retried: true });
    if (retry.length) await pass(retry, 1, deps, set, []);
    return jobs.map(j => ({ ...states.get(j.device.id)! }));
}

/** One pass: every job over its transport number `attempt`; lanes in parallel, limited inside a lane. */
async function pass(jobs: UploadJob[], attempt: number, deps: UploadDeps, set: SetState, failed: UploadJob[]): Promise<void> {
    const lanes = new Map<TransportId, UploadJob[]>();
    for (const j of jobs) {
        const t = j.transports[attempt];
        lanes.set(t, [...(lanes.get(t) || []), j]);
    }
    await Promise.all([...lanes].map(([t, list]) => lane(t, list, deps, set, failed)));
}

/** Runs the jobs of one transport with at most `limit` at a time. */
async function lane(t: TransportId, list: UploadJob[], deps: UploadDeps, set: SetState, failed: UploadJob[]): Promise<void> {
    const limit = Math.max(1, deps.limits?.[t] ?? TRANSPORT_LIMITS[t]);
    const queue = [...list];
    const worker = async (): Promise<void> => {
        for (let j = queue.shift(); j; j = queue.shift()) {
            try {
                await withTimeout(one(j, t, deps, set), deps.timeoutMs ?? 300000, "the upload");
            } catch (e) {
                set(j, { status: "failed", transport: t, message: reason(e) });
                failed.push(j);
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
}

/** The upload of one device over one transport. Throws on failure; the connection is always closed. */
async function one(j: UploadJob, t: TransportId, deps: UploadDeps, set: SetState): Promise<void> {
    const plugin = deps.plugin(t);
    if (!plugin) throw new Error(`${TRANSPORT_NAMES[t]} is not available in this browser`);
    const log = (line: string) => { set(j, { log: [...set(j, {}, false).log, line] }); };
    const ui: TransportUi = {
        log, status: () => { },
        pickTarget: async () => null,                          // the target is known: a plugin must not ask
        askPin: (name, wrong) => deps.askPin ? deps.askPin(name, wrong) : Promise.resolve(null)
    };
    if (GESTURE_TRANSPORTS.includes(t) && deps.gesture) {
        set(j, { status: "waiting", transport: t, message: `waiting for you: choose ${j.name} in the ${TRANSPORT_NAMES[t]} dialog` });
        await deps.gesture(j, t);
    }
    set(j, { status: "connecting", transport: t, message: `connecting over ${TRANSPORT_NAMES[t]} ...` });
    const conn = await plugin.open(deps.env(), targetFor(j.device, t, j.name), ui);
    try {
        set(j, { status: "uploading", message: "uploading ..." });
        await deps.upload(conn, log);
        set(j, { status: "restarting", message: "program sent, the board restarts ..." });
        let note = "";
        try { await conn.afterUpload(); } catch (e) { note = " (no answer after the restart yet)"; log("after the restart: " + reason(e)); }
        set(j, { status: "done", message: "uploaded" + note });
    } finally {
        await conn.close().catch(() => { /* already gone */ });
    }
}
