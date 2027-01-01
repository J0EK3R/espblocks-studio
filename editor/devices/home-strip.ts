// home-strip.ts - the "My devices" strip on the home page of the studio (task 233).
//
// PXT renders the home page with React, so the strip is DOM decoration like project-cards.ts: a MutationObserver puts one
// `#esp-home-strip` at the top of the home dialog while the home page is shown (the "New Project" card exists) and removes it
// elsewhere. It shows up to four compact device cards (photo, name, state, badges), an "Add device" button (task 249, the same
// chooser as in the Devices dialog) and an "All devices" button. Without any device it stays as a compact box (title, one line
// of text, "Add device") so a fresh install can add its first board right on the home page.

import { boardPhoto } from "./board-art";
import { DevicesHost, openAddChooser } from "./devices-ui";
import { badgeRow, injectBadgeStyle } from "./transport-badges";
import { deviceBadges } from "./transport-state";

/**
 * PXT pads the top of the home tab by the header height (`padding-top: calc(menu height + 2rem) !important`) so the first
 * content clears the fixed header. The strip already adds the header height to its own margin, so with the strip the space
 * would be counted twice (about 100 px of nothing). While the strip is there, the tab's padding is dropped: the strip clears
 * the header itself and the "My Projects" row follows at its own 16 px. Without the strip nothing changes.
 */
const GAP_CSS = "#esp-home-strip ~ .tabsegment { padding-top: 0 !important; }";

/** Adds the gap rule once. */
function injectGapStyle(): void {
    if (document.getElementById("esp-home-gap-style")) return;
    const style = Object.assign(document.createElement("style"), { id: "esp-home-gap-style", textContent: GAP_CSS });
    document.head.appendChild(style);
}

/** How many device cards the strip shows. */
const MAX_CARDS = 4;

/** Builds the strip for the current list. */
function build(host: DevicesHost): HTMLElement {
    const env = host.badgeEnv();
    const strip = document.createElement("section");
    strip.id = "esp-home-strip";
    strip.setAttribute("aria-label", "My devices");
    // the home dialog starts under the PXT header: leave its height free so the strip is not covered by it
    const top = Math.round(document.getElementById("mainmenu")?.getBoundingClientRect().bottom || 0);
    strip.style.cssText = `margin:${top + 12}px 16px 0;padding:10px 12px;background:#fff;border:1px solid #cfd8d8;border-radius:10px;color:#1b2a2a;font:14px/1.4 sans-serif`;
    const head = document.createElement("div");
    head.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px";
    const title = Object.assign(document.createElement("strong"), { textContent: "My devices" });
    const list = host.store.list();
    const btnCss = "padding:6px 12px;min-height:44px;border:0;border-radius:4px;color:#fff;font:bold 14px sans-serif;cursor:pointer";
    // the tap goes straight to the chooser: its browser dialogs (USB, Bluetooth) need the user activation of this click
    const add = Object.assign(document.createElement("button"), { id: "esp-home-add", type: "button", textContent: "Add device", title: "Add a board by USB, Bluetooth, WiFi or Radio without uploading a program" });
    add.style.cssText = btnCss + ";background:#c0561a";
    add.addEventListener("click", () => openAddChooser(host));
    const buttons = document.createElement("div");
    buttons.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
    buttons.append(add);
    if (list.length > 0) {
        const all = Object.assign(document.createElement("button"), { id: "esp-home-all", type: "button", textContent: "All devices" });
        all.style.cssText = btnCss + ";background:#37474f";
        all.addEventListener("click", () => host.openPanel());
        buttons.append(all);
    }
    head.append(title, buttons);
    if (list.length === 0) {
        // compact empty state: one short line, no photos
        const hint = Object.assign(document.createElement("div"), { id: "esp-home-empty", textContent: "No boards yet. Add your first one to see it here." });
        hint.style.cssText = "margin:4px 0 0;color:#37474f";
        strip.append(head, hint);
        return strip;
    }
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:10px;overflow-x:auto;padding:8px 0 2px";
    for (const d of list.slice(0, MAX_CARDS)) {
        const card = document.createElement("div");
        card.className = "esp-home-device";
        card.dataset.deviceId = d.id;
        card.style.cssText = "display:flex;flex-direction:column;gap:4px;flex:0 0 150px;min-width:0";
        const name = Object.assign(document.createElement("div"), { textContent: host.store.displayName(d) });
        name.style.cssText = "font-weight:bold;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
        card.append(boardPhoto(d.boardTitle, "100%"), name, badgeRow(deviceBadges(d, env), { compact: true }));
        row.append(card);
    }
    strip.append(head, row);
    return strip;
}

/** Keeps the strip in sync with the home page and the device list. */
export function installHomeStrip(host: DevicesHost): void {
    injectBadgeStyle();
    injectGapStyle();
    let pending = false;
    const sync = () => {
        pending = false;
        // the strip is the first thing of the home dialog, above the "My Projects" heading
        const home = document.querySelector(".newprojectcard") ? document.querySelector(".projectsdialog") : null;
        const old = document.getElementById("esp-home-strip");
        if (!home) { old?.remove(); return; }
        const fresh = build(host);
        // nothing changed since the last pass (the page mutates a lot): keep the strip, do not touch the DOM
        fresh.dataset.sig = fresh.textContent! + [...fresh.querySelectorAll<HTMLElement>(".esp-badge")].map(b => b.dataset.state).join();
        if (old && old.dataset.sig === fresh.dataset.sig && home.firstElementChild === old) return;
        if (old) old.replaceWith(fresh); else home.insertBefore(fresh, home.firstChild);
    };
    const schedule = () => { if (!pending) { pending = true; requestAnimationFrame(sync); } };
    host.store.onChange(schedule);
    new MutationObserver(records => {
        // our own strip changes must not retrigger the sync (endless loop)
        if (records.every(r => (r.target as HTMLElement).closest?.("#esp-home-strip") || (r.addedNodes[0] as HTMLElement | undefined)?.id === "esp-home-strip")) return;
        schedule();
    }).observe(document.body, { childList: true, subtree: true });
    schedule();
}
