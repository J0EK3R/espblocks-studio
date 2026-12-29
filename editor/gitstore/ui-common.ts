// ui-common.ts - small pieces shared by the dialogs of the repository storage: the style sheet, a toast, error boxes and links.
//
// Every text that may come from outside (project names, GitHub messages, repository names) is set with textContent only.

import { el, openDialog } from "../card-dialog";
import { GitStoreError } from "./provider";
import { redact } from "./token-store";

let styleAdded = false;

/** Adds the style sheet of the storage dialogs (once). */
export function addGitStyle(): void {
    if (styleAdded) return;
    styleAdded = true;
    const css = `
.esp-gs-steps{margin:0 0 8px;padding-left:22px}
.esp-gs-steps li{margin:0 0 4px}
.esp-gs-note{font-size:13px;color:#455a64;margin:6px 0}
.esp-gs-warn{background:#fff3e0;border:2px solid #e65100;border-radius:8px;padding:8px 10px;margin:8px 0;color:#3e2723}
.esp-gs-bad{background:#ffebee;border:2px solid #c62828;border-radius:8px;padding:8px 10px;margin:8px 0;color:#3e1010}
.esp-gs-ok{margin:3px 0}
.esp-gs-check{list-style:none;margin:0;padding:0}
.esp-gs-check li{margin:4px 0;padding-left:26px;position:relative;overflow-wrap:anywhere}
.esp-gs-check li::before{position:absolute;left:0;top:0;font-weight:bold}
.esp-gs-check li.ok::before{content:"\\2713";color:#2e7d32}
.esp-gs-check li.warn::before{content:"!";color:#e65100}
.esp-gs-check li.bad::before{content:"\\2715";color:#c62828}
.esp-gs-check li.wait::before{content:"\\2026"}
.esp-gs-link{display:inline-flex;align-items:center;min-height:44px;padding:0 14px;margin:2px 0 8px;border:2px solid #455a64;border-radius:8px;color:inherit;font-weight:bold;text-decoration:none;box-sizing:border-box}
.esp-gs-label{display:flex;align-items:center;gap:10px;min-height:44px;margin:4px 0}
.esp-gs-label input[type=checkbox]{width:24px;height:24px;flex:none}
.esp-gs-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:8px}
.esp-gs-head .esp-gs-small{min-height:40px;min-width:80px;padding:4px 12px;border-radius:8px;border:2px solid #455a64;background:#fff;color:#1b2a2a;font:bold 14px sans-serif;cursor:pointer}
.esp-gs-list{list-style:none;margin:0;padding:0}
.esp-gs-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;border-top:1px solid #cfd8dc;padding:8px 0}
.esp-gs-row .esp-gs-name{font-weight:bold;overflow-wrap:anywhere}
.esp-gs-row .esp-gs-sub{font-size:13px;color:#455a64;overflow-wrap:anywhere}
.esp-gs-row .esp-gs-rowbtns{display:flex;gap:8px;flex:none}
.esp-gs-row button{min-height:40px;min-width:72px;padding:4px 12px;border-radius:8px;border:2px solid #00796b;background:#00796b;color:#fff;font:bold 14px sans-serif;cursor:pointer}
.esp-gs-row button.esp-gs-plain{background:#fff;color:#1b2a2a;border-color:#455a64}
.esp-gs-choice{margin:0 0 8px}
.esp-gs-toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:2147482000;max-width:calc(100vw - 32px);background:#263238;color:#fff;border-radius:8px;padding:10px 16px;font:15px/1.4 sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.4);overflow-wrap:anywhere}
.esp-card-actions button.esp-card-sync{position:absolute;top:56px;right:8px;color:#37474f}   /* under the trash: the name keeps its room */
.esp-card-sync .esp-sync-badge{position:absolute;right:-6px;bottom:-6px;min-width:18px;height:18px;border-radius:9px;background:#546e7a;color:#fff;font:bold 12px/18px sans-serif;text-align:center;border:2px solid #fff;box-sizing:content-box}
.esp-card-sync[data-state=notstored] .esp-sync-badge{display:none}
.esp-card-sync[data-state=uptodate] .esp-sync-badge{background:#2e7d32}
.esp-card-sync[data-state=local] .esp-sync-badge{background:#1565c0}
.esp-card-sync[data-state=remote] .esp-sync-badge{background:#6a1b9a}
.esp-card-sync[data-state=conflict] .esp-sync-badge{background:#e65100;border-radius:3px}
.esp-card-sync[data-state=removed] .esp-sync-badge{background:#455a64;border-radius:3px}
body.high-contrast .esp-gs-warn,body.high-contrast .esp-gs-bad{background:#000;color:#fff;border-color:#ffeb3b}
body.high-contrast .esp-gs-note,body.high-contrast .esp-gs-row .esp-gs-sub{color:#e0e0e0}
body.high-contrast .esp-gs-link,body.high-contrast .esp-gs-head .esp-gs-small,body.high-contrast .esp-gs-row button.esp-gs-plain{background:#000;color:#fff;border-color:#fff}
body.high-contrast .esp-gs-row{border-color:#fff}
body.high-contrast .esp-gs-row button{background:#ffeb3b;color:#000;border-color:#fff}
body.high-contrast .esp-gs-toast{background:#000;border:2px solid #fff}
body.high-contrast .esp-card-sync .esp-sync-badge{background:#000;color:#ffeb3b;border-color:#fff}
body.high-contrast .esp-card-actions button.esp-card-sync{color:#fff}
.esp-gs-head .esp-gs-small:focus-visible,.esp-gs-row button:focus-visible,.esp-gs-link:focus-visible,.esp-gs-label input:focus-visible{outline:3px solid #ffb300;outline-offset:2px}`;
    const style = document.createElement("style");
    style.id = "esp-gs-style";
    style.textContent = css;
    document.head.appendChild(style);
}

/** A link that opens in a new tab and looks like a button. */
export function linkButton(text: string, url: string): HTMLAnchorElement {
    const a = el("a", "esp-gs-link", text);
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
}

/** A paragraph. */
export function para(text: string, className = ""): HTMLParagraphElement {
    return el("p", className, text);
}

/** Shows a short message at the bottom of the window (role=status) for a few seconds. */
export function toast(text: string, ms = 6000): void {
    addGitStyle();
    document.querySelectorAll(".esp-gs-toast").forEach(t => t.remove());
    const t = el("div", "esp-gs-toast", text);
    t.setAttribute("role", "status");
    document.body.appendChild(t);
    setTimeout(() => t.remove(), ms);
}

/** The text of an error for people: our own errors already are plain English; anything else is redacted and cut. */
export function errorText(e: unknown): string {
    if (e instanceof GitStoreError) return e.message;
    return redact(String((e && (e as Error).message) || e)).slice(0, 300);
}

/** Shows an error box; resolves when closed. */
export async function showStoreError(title: string, e: unknown): Promise<void> {
    addGitStyle();
    await openDialog({ id: "esp-gs-error", title, role: "alertdialog", body: [para(errorText(e))], buttons: [{ label: "OK", kind: "primary", result: "ok", initialFocus: true }] }).result;
}

/** Shows an information box with an OK button. */
export async function showInfo(id: string, title: string, lines: string[]): Promise<void> {
    addGitStyle();
    await openDialog({ id, title, body: lines.map(l => para(l)), buttons: [{ label: "OK", kind: "primary", result: "ok", initialFocus: true }] }).result;
}

/** A readable board name. */
export function boardTitle(id: string): string {
    return ({ iotbit: "iot:bit", matrixbit: "Matrix-bit", webbitv2: "Web-bit V2", foxbit: "Fox:bit" } as { [k: string]: string })[id] || "";
}

/** Local time as HH:MM for "checked 18:42". */
export function clock(ms: number): string {
    return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}
