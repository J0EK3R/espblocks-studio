// devices-ui.ts - the "Devices" panel, the target chip text and the multi-upload progress dialog (task 224, docs/devices.md).
//
// Plain DOM like the other dialogs of the editor; element ids are stable because the Playwright tests use them
// (esp-dev-panel, esp-dev-row-<id>, esp-dev-sel-<id>, esp-up-row-<id>, ...). The list itself lives in DeviceStore.

import { BOX_CSS, BTN_CSS, el, modal } from "../ble/ble-ui";
import { Device, DeviceStore, TRANSPORT_NAMES, TRANSPORT_ORDER, TransportId, ago } from "./device-store";
import { boardPhoto } from "./board-art";
import { badgeRow, injectBadgeStyle } from "./transport-badges";
import { BadgeId, BadgeState, StateEnv, deviceBadges } from "./transport-state";
import { CancelledError, UploadState } from "./multi-upload";
import { AddKind, AddResult } from "./add-device";

/** What the panel may ask of the editor. */
export interface DevicesHost {
    store: DeviceStore;
    /** The runtime version the editor installs (content hash); a device with another one is flagged. */
    runtimeVersion: string;
    /** Scans WiFi and radio now; resolves with a note for the user ("" when all went fine). */
    refresh(): Promise<string>;
    /** Opens the console of a device over its best transport. */
    openConsole(d: Device): Promise<void>;
    /** Restarts the board. */
    restart(d: Device): Promise<void>;
    /** Uploads the current program to the selected devices (the multi-upload dialog opens). */
    uploadSelected(): Promise<void>;
    /** Opens the Devices panel (the project chip and the home strip call it). */
    openPanel(): void;
    /** What the editor has set up (PIN, access code, broker): the input of the transport badges. */
    badgeEnv(): StateEnv;
    /** Setup dialogs of the transports (the empty state links to them). */
    setup(t: "ble" | "espnow" | "mqtt"): void;
    /** Yes / no question (a dialog in the editor, faked in tests). */
    confirm(text: string): Promise<boolean>;
    /** Name of the board type selected in the editor (e.g. "Fox:bit"), for the mismatch warning. */
    editorBoard(): string;
    /** Error text of an exception for the user. */
    explain(e: unknown): string;
    /** Add device (task 239): connects briefly / scans, records the board(s) in the list, never uploads. Start it directly from the tap. */
    addDevice(kind: AddKind): Promise<AddResult>;
    /** Whether a way to add a board can be used here; `reason` says why not (shown in the chooser). */
    addAvailability(kind: AddKind): { ok: boolean; reason: string };
    /** Installs only the runtime on a listed USB board (task 250; no flash). Start it directly from the tap; `log` gets progress lines. */
    installRuntime(deviceId: string, log: (line: string) => void): Promise<AddResult>;
    /** Opens the flasher dialog (an empty board added over USB needs the runtime first). */
    openFlasher(): void;
}

/** The four ways of "Add device": label, hint under it and the id of the button. */
const ADD_CHOICES: { kind: AddKind; label: string; hint: string }[] = [
    { kind: "usb", label: "USB cable", hint: "Plug the board in first. A running program on it is stopped." },
    { kind: "ble", label: "Bluetooth", hint: "Choose the board (ESPBlocks-...) in the browser's list." },
    { kind: "mqtt", label: "WiFi", hint: "Looks for the boards on your WiFi channel." },
    { kind: "espnow", label: "Radio", hint: "Looks for boards with the USB radio stick." }
];

let panelOpen = false;

/** Text of the header chip for the selection ("" when nothing is selected). */
export function chipText(store: DeviceStore): string {
    const ids = store.selected();
    if (ids.length === 0) return "";
    if (ids.length > 1) return `${ids.length} devices \u2715`;
    const d = store.get(ids[0])!;
    const t = store.bestTransport(d);
    return `Target: ${store.displayName(d)}${t ? ` (${TRANSPORT_NAMES[t]})` : ""} \u2715`;
}

/** The status dot and word of a device. */
function statusCell(host: DevicesHost, d: Device): HTMLElement {
    const s = host.store.status(d);
    const color = s === "online" ? "#2e9d4a" : s === "offline" ? "#b23" : "#aaa";
    return el("span", "white-space:nowrap", { id: "esp-dev-status-" + d.id, title: s }, el("span", `display:inline-block;width:10px;height:10px;border-radius:50%;background:${color};margin-right:5px`), s);
}

/** localStorage key of the view mode ("cards" or "list"). */
export const VIEW_KEY = "espblocks.devices.view";

/** The stored view mode; cards is the default. */
export function viewMode(): "cards" | "list" {
    try { return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "cards"; } catch (e) { return "cards"; }
}

/** Maps a badge to the store's transport id (the broker badge is not a transport of the board). */
function transportOf(b: BadgeId): TransportId | null {
    return b === "broker" ? null : b;
}

/**
 * The badge row of one device. Click: a set-up transport is pinned as the one used first for uploads (click again = automatic);
 * a transport that is not set up opens its setup dialog (USB has none: the tooltip says what to do).
 */
function badges(host: DevicesHost, d: Device, note: HTMLElement): HTMLElement {
    const onClick = (b: BadgeId, state: BadgeState) => {
        const t = transportOf(b);
        if (state === "none") {
            if (b === "usb") note.textContent = "Press Add device > USB cable with this board plugged in (or Download once): it is then remembered here.";
            else host.setup(b === "broker" ? "mqtt" : b === "mqtt" ? "mqtt" : b);
        } else if (t) host.store.prefer(d.id, d.preferred === t ? null : t);
    };
    return badgeRow(deviceBadges(d, host.badgeEnv()), { onClick, preferred: d.preferred || null, idFor: b => `esp-dev-badge-${b}-${d.id}` });
}

/** Opens the Devices panel (one at a time). */
export function openDevicesPanel(host: DevicesHost): void {
    if (panelOpen) return;
    panelOpen = true;
    const note = el("p", "color:#7a4a00;min-height:1.3em;margin:6px 0;flex:none", { id: "esp-dev-note" });
    const table = el("div", "overflow:auto;flex:1 1 auto;min-height:0;padding:2px", { id: "esp-dev-table" });
    const viewBtn = el("button", BTN_CSS + ";background:#555;min-height:40px", { id: "esp-dev-view" });
    const add = el("button", BTN_CSS + ";background:#c0561a;min-height:40px", { id: "esp-dev-add", textContent: "Add device", title: "Add a board by USB, Bluetooth, WiFi or Radio without uploading a program" });
    const refresh = el("button", BTN_CSS + ";min-height:40px", { id: "esp-dev-refresh", textContent: "Refresh" });
    const all = el("button", BTN_CSS + ";background:#555;min-height:40px", { id: "esp-dev-all", textContent: "Select all online" });
    const upload = el("button", BTN_CSS + ";background:#c0561a;min-height:40px", { id: "esp-dev-upload", textContent: "Upload to selected" });
    const close = el("button", BTN_CSS + ";background:#777;min-height:40px", { id: "esp-dev-close", textContent: "Close" });
    const box = el("div", BOX_CSS + ";width:min(960px,96vw);box-sizing:border-box;max-height:94vh;display:flex;flex-direction:column", {},
        el("h3", "margin:0 0 6px;flex:none", { textContent: "Devices" }), table, note,
        el("div", "display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;flex:none", {}, add, refresh, all, upload, viewBtn, close));
    injectBadgeStyle();
    let view = viewMode();
    const remove = modal("esp-dev-panel", box);
    const unsubscribe = host.store.onChange(draw);

    function shut(): void { unsubscribe(); remove(); panelOpen = false; }
    close.addEventListener("click", shut);
    viewBtn.addEventListener("click", () => {
        view = view === "cards" ? "list" : "cards";
        try { localStorage.setItem(VIEW_KEY, view); } catch (e) { /* not remembered */ }
        draw();
    });
    refresh.addEventListener("click", () => void doRefresh());
    add.addEventListener("click", () => openAddChooser(host, note, shut));
    all.addEventListener("click", () => host.store.select(host.store.list().filter(d => host.store.status(d) === "online").map(d => d.id)));
    upload.addEventListener("click", () => { shut(); void host.uploadSelected(); });

    async function doRefresh(): Promise<void> {
        refresh.disabled = true;
        note.textContent = "Looking for boards ...";
        try { note.textContent = (await host.refresh()) || ""; } catch (e) { note.textContent = host.explain(e); }
        refresh.disabled = false;
    }

    /** One row of the table. */
    function row(d: Device): HTMLElement {
        const store = host.store;
        const sel = el("input", "width:24px;height:24px;flex:none", { id: "esp-dev-sel-" + d.id, type: "checkbox", checked: store.selected().includes(d.id) });
        sel.addEventListener("change", () => store.toggle(d.id, (sel as HTMLInputElement).checked));
        const differs = !!d.fw && !!host.runtimeVersion && d.fw !== host.runtimeVersion;
        const fw = el("span", differs ? "color:#a05a00" : "", { id: "esp-dev-fw-" + d.id, textContent: d.fw ? d.fw.slice(0, 8) + (differs ? " \u26A0" : "") : "unknown",
            title: differs ? "The runtime on this board differs from the editor's: the next upload updates it." : d.fw ? "runtime is current" : "runtime version not reported" });
        const rename = el("button", BTN_CSS + ";background:#555;padding:8px 12px;min-height:38px", { id: "esp-dev-rename-" + d.id, textContent: "Rename" });
        const consoleBtn = el("button", BTN_CSS + ";background:#555;padding:8px 12px;min-height:38px", { id: "esp-dev-console-" + d.id, textContent: "Console" });
        const restartBtn = el("button", BTN_CSS + ";background:#555;padding:8px 12px;min-height:38px", { id: "esp-dev-restart-" + d.id, textContent: "Restart" });
        const removeBtn = el("button", BTN_CSS + ";background:#a02020;padding:8px 12px;min-height:38px", { id: "esp-dev-remove-" + d.id, textContent: "Remove" });
        const pin = el("select", "font-size:14px;min-height:36px", { id: "esp-dev-pin-" + d.id, title: "Transport for uploads" },
            el("option", "", { value: "", textContent: "auto" }),
            ...TRANSPORT_ORDER.filter(t => d.transports[t]).map(t => el("option", "", { value: t, textContent: TRANSPORT_NAMES[t], selected: d.preferred === t })));
        pin.addEventListener("change", () => store.prefer(d.id, ((pin as HTMLSelectElement).value || null) as TransportId | null));
        rename.addEventListener("click", () => {
            const name = window.prompt("Name of this device in the list (only stored in this browser):", store.displayName(d));
            if (name !== null) store.rename(d.id, name);
        });
        consoleBtn.addEventListener("click", () => { note.textContent = ""; host.openConsole(d).catch(e => { note.textContent = host.explain(e); }); });
        restartBtn.addEventListener("click", () => { note.textContent = ""; host.restart(d).catch(e => { note.textContent = host.explain(e); }); });
        removeBtn.addEventListener("click", async () => { if (await host.confirm(`Remove ${store.displayName(d)} from the list? It reappears when it is seen again.`)) store.remove(d.id); });
        // a card per device that wraps: a line of identity and state, a line of details and the actions (works from 390 px wide)
        const head = el("div", "display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px", {}, sel,
            el("span", "font-weight:bold;font-size:15px", { id: "esp-dev-name-" + d.id, textContent: store.displayName(d) }), statusCell(host, d));
        const details = el("div", "display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;color:#444", {},
            el("span", "", { textContent: d.boardTitle || "?" }), el("span", "", { id: "esp-dev-seen-" + d.id, textContent: ago(d.lastSeen, Date.now()) }), fw, pin);
        const actions = el("div", "display:flex;flex-wrap:wrap;gap:6px", {}, rename, consoleBtn, restartBtn, removeBtn);
        // the card: board photo on top (left of the text in the list view), the transport badges under the details
        const photo = boardPhoto(d.boardTitle, "min(100%,200px)");
        const body = el("div", "display:flex;flex-direction:column;gap:6px;min-width:0;flex:1 1 auto", {}, head, details, badges(host, d, note), actions);
        const r = el("div", "", { id: "esp-dev-row-" + d.id, className: "esp-dev-card" + (store.selected().includes(d.id) ? " esp-dev-selected" : "") }, photo, body);
        if (view === "list") { r.style.flexDirection = "row"; r.style.alignItems = "flex-start"; r.style.gap = "10px"; }
        return r;
    }

    /** Redraws the table, the buttons and the empty state. */
    function draw(): void {
        const list = host.store.list();
        table.replaceChildren();
        if (list.length === 0) {
            table.className = "";
            const links = (["mqtt", "espnow", "ble"] as const).map(t => {
                const b = el("button", BTN_CSS + ";background:#6a3d9a;margin-right:6px", { id: "esp-dev-setup-" + t, textContent: ({ mqtt: "Set up WiFi", espnow: "Set up Radio", ble: "Set up Bluetooth" })[t] });
                b.addEventListener("click", () => host.setup(t));
                return b;
            });
            const photos = el("div", "display:flex;gap:10px;flex-wrap:wrap;margin:8px 0", {}, ...["iot:bit", "Matrix-bit", "Fox:bit", "Web-bit V2"].map(t => boardPhoto(t, "110px")));
            table.append(photos, el("p", "", { id: "esp-dev-empty", textContent: "No devices yet. Boards appear here once they are seen over WiFi or radio (press Refresh) or when you upload to them over USB or Bluetooth. Set up a transport first:" }),
                el("div", "", {}, ...links));
        }
        // cards: a grid (one column at 390 px); list: one row per board with a small photo
        table.className = view === "cards" ? "esp-dev-grid" : "esp-dev-list";
        viewBtn.textContent = view === "cards" ? "List view" : "Card view";
        for (const d of list) table.append(row(d));
        const n = host.store.selected().length;
        upload.disabled = n === 0;
        upload.textContent = n > 1 ? `Upload to ${n} selected` : "Upload to selected";
    }
    draw();
    void doRefresh();
}

/**
 * Opens the "Add device" chooser (one at a time): four big buttons; the result stays visible until the user closes it.
 * Used by the Devices panel (which passes its note line and a close callback) and by the home strip (task 249, no project and
 * no Devices panel open: both parameters are left out). It needs nothing of an open project.
 */
export function openAddChooser(host: DevicesHost, devicesNote?: HTMLElement, closeDevices?: () => void): void {
    if (document.getElementById("esp-add-panel")) return;
    const result = el("p", "min-height:1.3em;margin:10px 0 6px;color:#1b2a2a;font-weight:bold", { id: "esp-add-result" });
    const runtime = el("button", BTN_CSS + ";background:#1a7f37;min-height:48px;margin:0 0 8px;width:100%", { id: "esp-add-runtime", textContent: "Install runtime", hidden: true,
        title: "Writes only the ESPBlocks runtime: nothing is erased, no program is uploaded, your files stay" });
    const flash = el("button", BTN_CSS + ";background:#6a3d9a;min-height:44px;margin:0 0 8px", { id: "esp-add-flash", textContent: "Flash firmware", hidden: true });
    const cancel = el("button", BTN_CSS + ";background:#777;min-height:44px", { id: "esp-add-cancel", textContent: "Cancel" });
    const buttons: HTMLButtonElement[] = [];
    const choices = ADD_CHOICES.map(c => {
        const a = host.addAvailability(c.kind);
        const b = el("button", BTN_CSS + ";min-height:48px;width:100%;text-align:left;font-size:15px", { id: "esp-add-" + c.kind, textContent: c.label, disabled: !a.ok });
        b.style.opacity = a.ok ? "1" : "0.55";
        buttons.push(b);
        b.addEventListener("click", () => void run(c.kind));
        // the hint: what happens, or why the choice is not available here
        return el("div", "margin:0 0 10px", {}, b, el("div", "color:#555;font-size:13px;margin-top:3px", { id: "esp-add-hint-" + c.kind, textContent: a.ok ? c.hint : a.reason }));
    });
    const box = el("div", BOX_CSS + ";width:min(440px,94vw);box-sizing:border-box;max-height:94vh;overflow:auto", {},
        el("h3", "margin:0 0 4px", { textContent: "Add device" }),
        el("p", "margin:0 0 10px;color:#444", { textContent: "How is the board connected? It is only read, nothing is uploaded." }),
        ...choices, result, runtime, flash, cancel);
    const remove = modal("esp-add-panel", box);
    cancel.addEventListener("click", remove);
    flash.addEventListener("click", () => { remove(); closeDevices?.(); host.openFlasher(); });
    let runtimeFor = "";                                   // id of the board the runtime button acts on
    runtime.addEventListener("click", () => void installRuntime());

    /**
     * "Install runtime" / "Install this studio's runtime" (task 250). Everything in the dialog is locked while it runs (no double tap, no closing
     * half way); host.installRuntime() is called before anything is awaited because the port may need the browser's chooser.
     */
    async function installRuntime(): Promise<void> {
        const id = runtimeFor;
        if (!id) return;
        const all = [...buttons, runtime, flash, cancel];
        all.forEach(b => { b.disabled = true; });
        result.style.color = "#1b2a2a";
        result.textContent = "Installing the runtime (about 20 seconds, keep the cable plugged in) ...";
        let r: AddResult;
        try { r = await host.installRuntime(id, line => { result.textContent = "Installing the runtime: " + line.trim(); }); } catch (e) { r = { status: "failed", message: host.explain(e), offerRuntime: "install" }; }
        result.textContent = r.message;
        result.style.color = r.status === "failed" ? "#b00020" : r.status === "updated" ? "#1a7f37" : "#7a4a00";
        if (devicesNote) devicesNote.textContent = r.message;
        const again = !!r.offerRuntime;                      // a failed or cancelled install can be tried once more (not one that finished)
        runtime.hidden = !again; flash.hidden = !again || flash.hidden;
        ADD_CHOICES.forEach((c, i) => { buttons[i].disabled = !host.addAvailability(c.kind).ok; });
        runtime.disabled = false; flash.disabled = false; cancel.disabled = false;
        cancel.textContent = "Close";
    }

    /** Runs one way of adding. The chooser's browser dialog needs the tap, so nothing is awaited before addDevice(). */
    async function run(kind: AddKind): Promise<void> {
        buttons.forEach(b => { b.disabled = true; });
        runtime.disabled = true; flash.disabled = true;     // an earlier offer cannot be used while the next board is read
        cancel.disabled = true;
        result.textContent = "Working ...";
        result.style.color = "#1b2a2a";
        let r: AddResult;
        try { r = await host.addDevice(kind); } catch (e) { r = { status: "failed", message: host.explain(e) }; }
        result.textContent = r.message;
        result.style.color = r.status === "failed" ? "#b00020" : r.status === "added" || r.status === "updated" ? "#1a7f37" : "#7a4a00";
        if (devicesNote) devicesNote.textContent = r.message;
        flash.hidden = !r.offerFlash;
        runtimeFor = r.offerRuntime && r.device ? r.device.id : "";
        runtime.hidden = !runtimeFor;
        runtime.textContent = r.offerRuntime === "replace" ? "Install this studio's runtime" : "Install runtime";
        flash.textContent = runtimeFor ? "Flash firmware instead (erases everything)" : "Flash firmware";
        // the choices that can be used are available again (a second board can follow at once)
        ADD_CHOICES.forEach((c, i) => { buttons[i].disabled = !host.addAvailability(c.kind).ok; });
        runtime.disabled = false; flash.disabled = false;
        cancel.disabled = false;
        cancel.textContent = "Close";
    }
}

/** Mismatch confirm: lists devices whose board type differs from the editor's board (empty = nothing to ask). */
export function boardMismatch(store: DeviceStore, ids: string[], editorBoard: string): string[] {
    return ids.map(id => store.get(id)).filter((d): d is Device => !!d && !!d.boardTitle && d.boardTitle !== editorBoard).map(d => `${store.displayName(d)} (${d.boardTitle})`);
}

/** Handle of the progress dialog. */
export interface UploadDialog {
    /** Updates one row. */
    update(s: UploadState): void;
    /** Marks the run as finished: the Abort button goes, Close appears; `retry` is called by "Retry failed" (null hides it). */
    finish(retry: (() => void) | null): void;
    /** Closes the dialog. */
    close(): void;
    /**
     * A Bluetooth / USB device needs the user's click for the browser's chooser: shows "Choose ..." and "Skip" in the row.
     * Resolves on Choose, rejects (CancelledError-like "skipped") on Skip or when the run is aborted.
     */
    waitClick(deviceId: string, label: string): Promise<void>;
    /** Rejects every pending waitClick (the run was aborted). */
    cancelWaits(): void;
}

/**
 * Opens the multi-upload progress dialog with one row per device. While the run is active the dialog has an Abort button and
 * NO Close button (a run can never hide behind a closed dialog); `onAbort` is called when the user aborts.
 */
export function openUploadDialog(title: string, initial: UploadState[], onAbort: () => void): UploadDialog {
    const rows = new Map<string, HTMLElement>();
    const waits = new Map<string, (e: Error) => void>();
    const summary = el("p", "font-weight:bold;min-height:1.3em", { id: "esp-up-summary" });
    const list = el("div", "overflow:auto;flex:1 1 auto;min-height:0", { id: "esp-up-list" });
    const retry = el("button", BTN_CSS + ";background:#c0561a;min-height:40px", { id: "esp-up-retry", textContent: "Retry failed", hidden: true });
    const abort = el("button", BTN_CSS + ";background:#a02020;min-height:40px", { id: "esp-up-abort", textContent: "Abort" });
    const close = el("button", BTN_CSS + ";background:#777;min-height:40px", { id: "esp-up-close", textContent: "Close", hidden: true });
    const box = el("div", BOX_CSS + ";width:760px;box-sizing:border-box;max-height:94vh;display:flex;flex-direction:column", {}, el("h3", "margin:0 0 6px", { textContent: title }), summary, list,
        el("div", "display:flex;gap:8px;margin-top:8px", {}, retry, abort, close));
    const remove = modal("esp-up", box);
    let retryFn: (() => void) | null = null;
    close.addEventListener("click", () => remove());
    retry.addEventListener("click", () => { const f = retryFn; if (f) f(); });
    abort.addEventListener("click", () => { abort.disabled = true; abort.textContent = "Aborting ..."; onAbort(); });
    const color = (s: UploadState): string => s.status === "done" ? "#1a7f37" : s.status === "failed" ? "#b00020" : "#444";

    const dialog: UploadDialog = {
        update(s) {
            let r = rows.get(s.deviceId);
            if (!r) {
                r = el("div", "border-bottom:1px solid #ddd;padding:4px 0", { id: "esp-up-row-" + s.deviceId });
                rows.set(s.deviceId, r);
                list.append(r);
            }
            const logBox = el("pre", "display:none;max-height:140px;overflow:auto;background:#10181c;color:#cfe8e4;font:11px monospace;margin:4px 0 0;padding:4px", { id: "esp-up-log-" + s.deviceId, textContent: s.log.join("\n") });
            const logBtn = el("button", BTN_CSS + ";background:#555;padding:6px 10px;margin-left:6px", { textContent: "log" });
            logBtn.addEventListener("click", () => { logBox.style.display = logBox.style.display === "none" ? "block" : "none"; });
            const wasOpen = (r.querySelector("pre") as HTMLElement | null)?.style.display === "block";
            if (wasOpen) logBox.style.display = "block";
            const pending = r.querySelectorAll("[id^=esp-up-choose-],[id^=esp-up-skip-]");   // keep the chooser buttons while the row waits for the click
            r.replaceChildren(
                el("span", "font-weight:bold", { textContent: s.name }), " ",
                el("span", "color:" + color(s), { id: "esp-up-status-" + s.deviceId, textContent: `${s.status}${s.transport ? " (" + TRANSPORT_NAMES[s.transport] + (s.retried ? ", retry" : "") + ")" : ""}` }),
                el("span", "color:#555;margin-left:8px", { id: "esp-up-msg-" + s.deviceId, textContent: s.message }), logBtn, logBox);
            if (s.status === "waiting") for (const b of Array.from(pending)) r.append(b);
            summary.textContent = `${rows.size} device(s)`;
        },
        finish(f) {
            retryFn = f;
            retry.hidden = !f;
            abort.hidden = true;
            close.hidden = false;
            summary.textContent = summaryText([...list.querySelectorAll("[id^=esp-up-status-]")].map(e => e.textContent || ""));
        },
        close: () => remove(),
        waitClick(deviceId, label) {
            return new Promise<void>((resolve, reject) => {
                const choose = el("button", BTN_CSS + ";margin-left:8px;min-height:40px", { id: "esp-up-choose-" + deviceId, textContent: label });
                const skip = el("button", BTN_CSS + ";background:#777;margin-left:6px;min-height:40px", { id: "esp-up-skip-" + deviceId, textContent: "Skip" });
                const clear = () => { choose.remove(); skip.remove(); waits.delete(deviceId); };
                choose.addEventListener("click", () => { clear(); resolve(); });
                skip.addEventListener("click", () => { clear(); reject(new CancelledError("skipped by you", true)); });
                waits.set(deviceId, e => { clear(); reject(e); });
                rows.get(deviceId)?.append(choose, skip);
            });
        },
        cancelWaits() {
            for (const f of [...waits.values()]) f(new CancelledError("cancelled", true));
        }
    };
    for (const s of initial) dialog.update(s);
    return dialog;
}

/** "2 of 3 uploaded, 1 failed, 1 cancelled" from the status texts of the rows (the text starts with the status word). */
export function summaryText(statusTexts: string[]): string {
    const n = (w: string) => statusTexts.filter(t => t.startsWith(w)).length;
    const ok = n("done"), failed = n("failed"), cancelled = n("cancelled");
    return `${ok} of ${statusTexts.length} uploaded` + (failed ? `, ${failed} failed` : "") + (cancelled ? `, ${cancelled} cancelled` : "");
}
