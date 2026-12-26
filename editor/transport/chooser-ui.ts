// chooser-ui.ts - the one connection chooser of the Download button: lists every transport with its state and
// the reason when it cannot be used, offers "Set up ..." for transports that need it, and can remember the choice.
// Plain DOM; the element ids are stable because the Playwright tests use them (esp-conn, esp-conn-<id>, ...).

import { BOX_CSS, BTN_CSS, el, modal } from "../ble/ble-ui";
import { Availability, TransportPlugin } from "./registry";

/** One row of the chooser. */
export interface ChooserEntry {
    plugin: TransportPlugin;
    availability: Availability;
}

/** The answer: the chosen transport and whether to remember it. */
export interface ChooserAnswer {
    id: string;
    remember: boolean;
}

/**
 * Asks "send the program how?". `setup(id)` opens the setup dialog of a transport (the chooser stays open).
 * Resolves null when cancelled.
 */
export function chooseTransport(entries: ChooserEntry[], setup: (id: string) => void): Promise<ChooserAnswer | null> {
    return new Promise(resolve => {
        const remember = el("input", "", { id: "esp-conn-remember", type: "checkbox", checked: false });
        const rows = entries.map(e => {
            const ready = e.availability.state === "ready";
            const button = el("button", BTN_CSS, { id: "esp-conn-" + e.plugin.id, textContent: e.plugin.label, disabled: !ready, title: e.availability.reason || "" });
            const why = el("span", "color:#7a4a00;margin-left:8px", { id: "esp-conn-why-" + e.plugin.id, textContent: ready ? "" : e.availability.reason || "" });
            const row = el("div", "display:flex;align-items:center;gap:4px;margin:4px 0", {}, button, why);
            if (e.availability.state === "needs-setup") {
                const link = el("button", BTN_CSS + ";background:#6a3d9a", { id: "esp-conn-setup-" + e.plugin.id, textContent: "Set up ..." });
                link.addEventListener("click", () => setup(e.plugin.id));
                row.appendChild(link);
            }
            button.addEventListener("click", () => done(e.plugin.id));
            return row;
        });
        const cancel = el("button", BTN_CSS + ";background:#777", { id: "esp-conn-cancel", textContent: "Cancel" });
        const box = el("div", BOX_CSS, {}, el("h3", "margin:0 0 8px", { textContent: "Send the program how?" }), ...rows,
            el("div", "margin-top:6px", {}, cancel),
            el("label", "display:block;margin-top:6px", {}, remember, " Remember my choice (change it in the transport's setup dialog)"));
        const close = modal("esp-conn", box);
        const done = (id: string | null) => { close(); resolve(id ? { id, remember: remember.checked } : null); };
        cancel.addEventListener("click", () => done(null));
    });
}
