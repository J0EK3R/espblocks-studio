// target-ui.ts - the board picker of transports that discover boards (ESP-NOW: boards heard through the stick).

import { BOX_CSS, BTN_CSS, el, modal } from "../ble/ble-ui";
import { TargetEntry } from "./registry";

/** Lets the user pick one board. Resolves null when cancelled. `note` is shown under the list. */
export function chooseTarget(title: string, entries: TargetEntry[], note?: string): Promise<TargetEntry | null> {
    return new Promise(resolve => {
        const rows = entries.map(e => {
            const b = el("button", BTN_CSS + ";text-align:left", { id: "esp-pick-" + e.id, textContent: e.label + (e.detail ? "  (" + e.detail + ")" : "") });
            b.addEventListener("click", () => done(e));
            return el("div", "margin:4px 0", {}, b);
        });
        const cancel = el("button", BTN_CSS + ";background:#777", { id: "esp-pick-cancel", textContent: "Cancel" });
        const box = el("div", BOX_CSS, {}, el("h3", "margin:0 0 8px", { textContent: title }), ...rows,
            el("p", "color:#7a4a00", { id: "esp-pick-note", textContent: note || "" }), cancel);
        const close = modal("esp-pick", box);
        const done = (e: TargetEntry | null) => { close(); resolve(e); };
        cancel.addEventListener("click", () => done(null));
    });
}
