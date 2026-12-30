// home-strip.ts - the "My devices" strip on the home page of the studio (task 233).
//
// PXT renders the home page with React, so the strip is DOM decoration like project-cards.ts: a MutationObserver puts one
// `#esp-home-strip` at the top of the home dialog while the home page is shown (the "New Project" card exists) and removes it
// elsewhere. It shows up to four compact device cards (photo, name, state, badges) and an "All devices" button. Without any
// device it is not shown at all (no empty box on a fresh install).

import { boardPhoto } from "./board-art";
import { DevicesHost } from "./devices-ui";
import { badgeRow, injectBadgeStyle } from "./transport-badges";
import { deviceBadges } from "./transport-state";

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
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px";
    const title = Object.assign(document.createElement("strong"), { textContent: "My devices" });
    const all = Object.assign(document.createElement("button"), { id: "esp-home-all", type: "button", textContent: "All devices" });
    all.style.cssText = "padding:6px 12px;min-height:36px;border:0;border-radius:4px;background:#37474f;color:#fff;font:bold 13px sans-serif;cursor:pointer";
    all.addEventListener("click", () => host.openPanel());
    head.append(title, all);
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:10px;overflow-x:auto;padding-bottom:2px";
    for (const d of host.store.list().slice(0, MAX_CARDS)) {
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
    let pending = false;
    const sync = () => {
        pending = false;
        // the strip is the first thing of the home dialog, above the "My Projects" heading
        const home = document.querySelector(".newprojectcard") ? document.querySelector(".projectsdialog") : null;
        const old = document.getElementById("esp-home-strip");
        if (!home || host.store.list().length === 0) { old?.remove(); return; }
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
