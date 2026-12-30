// device-chip.ts - the project header's view of the upload target (task 233): a chip with the board photo, the name and the
// transport badges of the selected device, and a popover with the details. Nothing is shown about a device when none or several
// are selected: "No device selected" / "<n> devices" with the summary badges (a badge is online only when it is online everywhere).
//
// The chip replaces the task 224 chip "Target: <name> (WiFi) x" (same id `esp-target-chip`, same text) and only appears while a device
// is selected, so the header row stays as short as before for users without a target. Clicking it opens the popover, whose
// "Clear target" button does what the click on the old chip did. header-bar.ts moves it into the "Device" menu when the header is too narrow.

import { addHeaderButton, markMenu } from "../header-bar";
import { boardPhoto } from "./board-art";
import { DevicesHost, chipText } from "./devices-ui";
import { badgeRow, injectBadgeStyle } from "./transport-badges";
import { BadgeId, BadgeState, deviceBadges, summarize, usableCount } from "./transport-state";
import { Device, TransportId } from "./device-store";

/** The devices the chip talks about: the selected ones. */
function targets(host: DevicesHost): Device[] {
    return host.store.selected().map(id => host.store.get(id)!).filter(Boolean);
}

/** Fills the chip with photo, name and badges (called on every change). */
function renderChip(chip: HTMLButtonElement, host: DevicesHost): void {
    const list = targets(host);
    const env = host.badgeEnv();
    const label = document.createElement("span");
    label.style.cssText = "max-width:16em;overflow:hidden;text-overflow:ellipsis";
    chip.replaceChildren();
    // the text the old chip had ("Target: Desk 4 (WiFi)" / "3 devices"), without its cross; the narrow-screen menu mark uses it too
    const text = chipText(host.store).replace(/ \u2715$/, "");
    markMenu(text || null);
    if (list.length === 0) {
        chip.title = "No upload target chosen: Download asks which board to use.";
    } else if (list.length === 1) {
        const d = list[0];
        label.textContent = text;
        // narrow screens: only the count of usable transports (the full badges are in the popover)
        const count = document.createElement("span");
        count.className = "esp-chip-count";
        count.textContent = String(usableCount(d, env));
        chip.append(boardPhoto(d.boardTitle, "32px"), label, badgeRow(deviceBadges(d, env), { compact: true }), count);
        chip.title = `${host.store.displayName(d)}: click for its connections or to clear the target`;
    } else {
        label.textContent = text;
        chip.append(label, badgeRow(summarize(list, env), { compact: true }));
        chip.title = `${list.length} devices selected: click for the list or to clear the target`;
    }
    chip.setAttribute("aria-label", chip.title);
}

/** Closes the open popover, if any. */
function closePopover(): void {
    document.getElementById("esp-device-popover")?.remove();
}

/** Opens the popover under the chip: photo, state, clickable badges, "Open Devices" and "Clear target". */
function openPopover(chip: HTMLElement, host: DevicesHost): void {
    const was = document.getElementById("esp-device-popover");
    closePopover();
    if (was) return;                                              // a second click closes it
    const list = targets(host);
    const env = host.badgeEnv();
    const pop = document.createElement("div");
    pop.id = "esp-device-popover";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Upload target");
    pop.style.cssText = "position:fixed;z-index:1100;background:#fff;color:#1b2a2a;border-radius:8px;box-shadow:0 4px 18px rgba(0,0,0,.4);padding:12px;" +
        "font:13px/1.45 sans-serif;width:min(320px,calc(100vw - 16px));box-sizing:border-box;display:flex;flex-direction:column;gap:8px";
    const button = (id: string, text: string, onClick: () => void, bg = "#37474f") => {
        const b = document.createElement("button");
        b.id = id;
        b.type = "button";
        b.textContent = text;
        b.style.cssText = `padding:8px 12px;min-height:40px;border:0;border-radius:4px;background:${bg};color:#fff;font:bold 13px sans-serif;cursor:pointer`;
        b.addEventListener("click", onClick);
        return b;
    };
    for (const d of list) {
        const onClick = (b: BadgeId, state: BadgeState) => {
            if (state === "none") { if (b !== "usb") host.setup(b === "broker" ? "mqtt" : b === "mqtt" ? "mqtt" : b); }    // USB has no setup dialog
            else if (b !== "broker") host.store.prefer(d.id, d.preferred === (b as TransportId) ? null : (b as TransportId));
            closePopover();
        };
        const name = Object.assign(document.createElement("div"), { textContent: host.store.displayName(d) + (d.boardTitle ? ` (${d.boardTitle})` : "") });
        name.style.fontWeight = "bold";
        const head = document.createElement("div");
        head.style.cssText = "display:flex;gap:10px;align-items:center";
        head.append(boardPhoto(d.boardTitle, "88px"), name);
        pop.append(head, badgeRow(deviceBadges(d, env), { onClick, preferred: d.preferred || null, idFor: b => `esp-pop-badge-${b}` }));
    }
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
    row.append(button("esp-pop-devices", "Open Devices", () => { closePopover(); host.openPanel(); }, "#0b7a75"));
    if (list.length > 0) row.append(button("esp-pop-clear", "Clear target", () => { host.store.select([]); closePopover(); }, "#a02020"));
    pop.append(row);
    document.body.append(pop);
    // folded into the "Device" menu (it closes on the click): anchor to the menu button instead of the hidden chip
    const anchor = document.getElementById("esp-header-bar")?.classList.contains("esp-hb-menu") ? document.getElementById("esp-header-menu-button") || chip : chip;
    const r = anchor.getBoundingClientRect();
    // below the chip, but always completely inside the window (small screens: moved up, scrolls when still too tall)
    pop.style.maxHeight = "calc(100vh - 16px)";
    pop.style.overflow = "auto";
    pop.style.top = Math.max(8, Math.min(Math.round(r.bottom + 6), window.innerHeight - pop.offsetHeight - 8)) + "px";
    pop.style.left = Math.max(8, Math.min(Math.round(r.left), window.innerWidth - pop.offsetWidth - 8)) + "px";
}

/** Adds the chip to the header bar and keeps it current. Returns the button (tests and the narrow layout rules use its id). */
export function installDeviceChip(host: DevicesHost): HTMLButtonElement {
    injectBadgeStyle();
    const chip = document.createElement("button");
    chip.id = "esp-target-chip";
    chip.style.cssText = "background:#37474f;display:inline-flex;align-items:center;gap:6px;padding:3px 8px";
    const style = document.createElement("style");
    // wide: full badges; below 700 px the badge row gives way to the count of usable transports
    style.textContent = ".esp-chip-count{display:none;background:#0b7a75;border-radius:10px;padding:0 6px}@media (max-width:700px){#esp-target-chip .esp-badge-row{display:none}#esp-target-chip .esp-chip-count{display:inline}}" +
        "#esp-header-bar.esp-hb-menu #esp-target-chip .esp-badge-row{display:inline-flex}#esp-header-bar.esp-hb-menu #esp-target-chip .esp-chip-count{display:none}";
    document.head.append(style);
    chip.addEventListener("click", () => openPopover(chip, host));
    addHeaderButton(chip, () => host.store.selected().length > 0);
    const draw = () => renderChip(chip, host);
    host.store.onChange(draw);
    draw();
    document.addEventListener("keydown", ev => { if (ev.key === "Escape") closePopover(); });
    document.addEventListener("click", ev => {                    // a click outside closes the popover
        const t = ev.target as Node;
        if (!document.getElementById("esp-device-popover")?.contains(t) && !chip.contains(t)) closePopover();
    });
    return chip;
}
