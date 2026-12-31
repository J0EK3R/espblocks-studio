// multi-upload.ts - one program to several boards in one step (task 224, docs/devices.md).
//
// `runUploads` is independent of the editor's global connection and console: for every selected device it picks a transport,
// opens its own Connection through the transport plugin, runs the upload through the injected `upload` function, restarts
// the board and closes the connection again. Every device has its own state, so one failure never stops the others.
//
// Concurrency: every transport is a "lane". Lanes run at the same time (a WiFi board and a radio board upload in parallel).
// Inside a lane at most TRANSPORT_LIMITS[transport] devices run at once: WiFi/MQTT sessions are independent (4 at a time),
// the radio stick, the browser's Bluetooth chooser and a USB port serve one board at a time.
// A device that failed and has another transport that may work WITHOUT a browser chooser gets ONE more try over that transport,
// but only after the first attempt was really stopped (connection closed): two uploads never run on one board at the same time.
// The whole run can be aborted (UploadControl), a hanging attempt is cancelled at its time limit (review B4, B5).

import { Connection, Env, TargetEntry, TransportPlugin, TransportUi } from "../transport/registry";
import { Device, DeviceStore, TRANSPORT_NAMES, TRANSPORT_ORDER, TransportId } from "./device-store";

/** How many uploads of one transport may run at the same time. */
export const TRANSPORT_LIMITS: { [t in TransportId]: number } = { mqtt: 4, espnow: 1, ble: 1, usb: 1 };

/** Transports whose connection needs a user gesture (the browser's device / port chooser): one click per device. */
export const GESTURE_TRANSPORTS: TransportId[] = ["ble", "usb"];

/** Progress of one device. */
export type UploadStatus = "queued" | "waiting" | "connecting" | "uploading" | "restarting" | "done" | "failed" | "cancelled";

/** Thrown inside an attempt that was cancelled (abort of the run, skip of a chooser, time limit). */
export class CancelledError extends Error {
    /** true = the user decided (abort, skip): shown as cancelled and never retried; false = the time limit (a failure). */
    constructor(message = "cancelled", public readonly final = false) {
        super(message);
        this.name = "CancelledError";
    }
}

/** Abort switch of a whole run (the dialog's Abort button). */
export class UploadControl {
    aborted = false;
    private listeners = new Set<() => void>();
    /** Stops the run: queued devices are cancelled, running attempts are cancelled and their connections closed. */
    abort(): void {
        this.aborted = true;
        for (const f of [...this.listeners]) f();
    }
    /** Calls `fn` on abort (at once when already aborted); returns the remover. */
    onAbort(fn: () => void): () => void {
        if (this.aborted) { fn(); return () => { /* nothing registered */ }; }
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
    }
}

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
    /** Transports to try, best first (the first is tried, the next one without a chooser is the single retry). */
    transports: TransportId[];
    /** Runtime: the attempt of this job is cancelled with this reason (set by the lane at the time limit or by an abort). */
    cancel?: (reason: Error) => void;
    /** Runtime: the attempt could not be stopped (its connection did not close in time): the board is never touched again. */
    stuck?: boolean;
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
    /** Abort switch of the run (optional). */
    control?: UploadControl;
    /** Yes / no question for a board that cannot tell its id (USB / Bluetooth targets). Missing = no. */
    confirm?(text: string): Promise<boolean>;
    /** How long a cancelled attempt may take to finish before its board is given up (default 10 s). */
    settleMs?: number;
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

/** Text of an error for the dialog. */
function reason(e: unknown): string {
    return String((e as Error)?.message || e);
}

/** Resolves with `p`, or with `fallback` after `ms`; the timer is always cleared (a pending timer would keep a test process alive). */
function bounded<T, F>(p: Promise<T>, ms: number, fallback: F): Promise<T | F> {
    let timer: ReturnType<typeof setTimeout>;
    const limit = new Promise<F>(resolve => { timer = setTimeout(() => resolve(fallback), ms); });
    return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

/** Transport of the single automatic retry: the next one that needs no browser chooser (Bluetooth / USB are never tried unasked). */
export function retryTransport(j: UploadJob): TransportId | null {
    return j.transports.slice(1).find(t => !GESTURE_TRANSPORTS.includes(t)) || null;
}

/** Uploads to every job. Resolves with the final state of every device when all are done, failed or cancelled (never rejects). */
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
    await pass(jobs.filter(j => j.transports.length), j => j.transports[0], deps, set, failed);
    // the second chance: a failed device whose first attempt is really over and that has another way WITHOUT a browser chooser
    const retry = failed.filter(j => !j.stuck && !deps.control?.aborted && states.get(j.device.id)!.status === "failed" && retryTransport(j));
    for (const j of retry) set(j, { status: "queued", message: `retrying over ${TRANSPORT_NAMES[retryTransport(j)!]}`, retried: true });
    if (retry.length) await pass(retry, j => retryTransport(j)!, deps, set, []);
    return jobs.map(j => ({ ...states.get(j.device.id)! }));
}

/** One pass: every job over the transport `pick` names; lanes in parallel, limited inside a lane. */
async function pass(jobs: UploadJob[], pick: (j: UploadJob) => TransportId, deps: UploadDeps, set: SetState, failed: UploadJob[]): Promise<void> {
    const lanes = new Map<TransportId, UploadJob[]>();
    for (const j of jobs) {
        const t = pick(j);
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
            if (deps.control?.aborted) { set(j, { status: "cancelled", transport: t, message: "cancelled" }); continue; }
            await attempt(j, t, deps, set);
            if (set(j, {}, false).status === "failed") failed.push(j);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
}

/**
 * One attempt of one device with its time limit. A timeout or an abort CANCELS the attempt: its connection is closed and the
 * attempt is awaited (at most settleMs) before the next attempt to this board can start. A board whose attempt cannot be
 * stopped is marked stuck and never touched again by this run (one() marks it when close() hangs; the outer limit of
 * timeoutMs + settleMs is only the safety net for an attempt that does not end at all).
 */
async function attempt(j: UploadJob, t: TransportId, deps: UploadDeps, set: SetState): Promise<void> {
    const timer = setTimeout(() => j.cancel?.(new CancelledError(`the upload timed out after ${Math.round((deps.timeoutMs ?? 300000) / 1000)} s`)), deps.timeoutMs ?? 300000);
    const finished = one(j, t, deps, set).then(() => null, (e: unknown) => e);
    const outcome = await bounded(finished, (deps.timeoutMs ?? 300000) + (deps.settleMs ?? 10000), "stuck" as const);
    clearTimeout(timer);
    if (outcome === null) return;
    if (outcome === "stuck") {
        j.stuck = true;
        set(j, { status: "failed", transport: t, message: "the upload could not be stopped; this board is left alone" });
        return;
    }
    const e = outcome as Error;
    if (e instanceof CancelledError && e.final) { j.stuck = true; set(j, { status: "cancelled", transport: t, message: e.message }); }   // decided by the user: no retry
    // the attempt ended with an error but its connection did not close in time (one() marked the job stuck): no retry follows
    else if (j.stuck) set(j, { status: "failed", transport: t, message: `${reason(e)} (the upload could not be stopped; this board is left alone)` });
    else set(j, { status: "failed", transport: t, message: reason(e) });
}

/** The upload of one device over one transport. Throws on failure or cancel; the connection is always closed (bounded). */
async function one(j: UploadJob, t: TransportId, deps: UploadDeps, set: SetState): Promise<void> {
    const plugin = deps.plugin(t);
    if (!plugin) throw new Error(`${TRANSPORT_NAMES[t]} is not available in this browser`);
    // every await below is raced against this promise: cancelling (timeout, abort) ends the attempt at once
    let cancelNow: (e: Error) => void = () => { };
    const cancelled = new Promise<never>((_, reject) => { cancelNow = reject; });
    cancelled.catch(() => { /* handled by the races */ });
    j.cancel = cancelNow;
    const unhook = deps.control ? deps.control.onAbort(() => cancelNow(new CancelledError("cancelled", true))) : () => { };
    const race = <T>(p: Promise<T>): Promise<T> => Promise.race([p, cancelled]);
    const log = (line: string) => { set(j, { log: [...set(j, {}, false).log, line] }); };
    const ui: TransportUi = {
        log, status: () => { },
        pickTarget: async () => null,                          // the target is known: a plugin must not ask
        askPin: (name, wrong) => deps.askPin ? deps.askPin(name, wrong) : Promise.resolve(null),
        confirm: text => deps.confirm ? deps.confirm(text) : Promise.resolve(false)
    };
    let conn: Connection | null = null;
    try {
        if (GESTURE_TRANSPORTS.includes(t) && deps.gesture) {
            set(j, { status: "waiting", transport: t, message: `waiting for you: choose ${j.name} in the ${TRANSPORT_NAMES[t]} dialog` });
            await race(deps.gesture(j, t));
        }
        set(j, { status: "connecting", transport: t, message: `connecting over ${TRANSPORT_NAMES[t]} ...` });
        const opening = plugin.open(deps.env(), targetFor(j.device, t, j.name), ui);
        // a connection that arrives after the cancel is closed at once (nobody uses it)
        let abandoned = false;
        opening.then(c => { if (abandoned) void c.close().catch(() => { }); }, () => { });
        try { conn = await race(opening); } catch (e) { abandoned = true; throw e; }
        const open = conn;
        set(j, { status: "uploading", message: "uploading ..." });
        await race(deps.upload(open, log));
        set(j, { status: "restarting", message: "program sent, the board restarts ..." });
        let note = "";
        try { await race(open.afterUpload()); } catch (e) {
            if (e instanceof CancelledError) throw e;
            note = " (no answer after the restart yet)";
            log("after the restart: " + reason(e));
        }
        set(j, { status: "done", message: "uploaded" + note });
    } finally {
        unhook();
        j.cancel = undefined;
        const c = conn as Connection | null;
        // A close() that does not finish in time leaves the connection possibly open: the job is marked stuck HERE, so the
        // outcome never depends on which timer (this one or attempt()'s outer limit) expires first, and no retry can follow.
        if (c && !(await bounded(c.close().then(() => true, () => true /* already gone */), deps.settleMs ?? 10000, false))) j.stuck = true;
    }
}
