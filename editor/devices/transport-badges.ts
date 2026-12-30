// transport-badges.ts - the row of transport badges (USB, BLE, Radio, WiFi, MQTT) used by the device cards, the project chip and
// the home strip (task 233). The state is never shown by colour alone: a glyph (dot = reachable now, check = set up, plus = not
// set up), the outline (dashed = not set up) and the tooltip / aria-label carry it too.

import { BadgeId, BadgeState, BADGE_LABELS, badgeText } from "./transport-state";

/** CSS of the badges and the card parts of the device UI (injected once). */
const CSS = `
.esp-badge{display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:12px;font:600 12px/1.4 sans-serif;border:1px solid transparent;white-space:nowrap;box-sizing:border-box}
button.esp-badge{cursor:pointer;min-height:36px}
.esp-badge-online{background:#0b7a75;color:#fff}
.esp-badge-configured{background:#6b7878;color:#fff}
.esp-badge-none{background:#fff;color:#4a5757;border:1px dashed #6b7878}
.esp-badge-preferred{box-shadow:0 0 0 2px #ffb300}
.esp-badge-row{display:inline-flex;flex-wrap:wrap;gap:4px;align-items:center}
.esp-badge-compact .esp-badge{padding:0 5px;font-size:11px;min-height:0}
body.high-contrast .esp-badge-online{background:#000;color:#ff0}
body.high-contrast .esp-badge-configured{background:#fff;color:#000;border:2px solid #000}
body.high-contrast .esp-badge-none{border:2px dashed #000;color:#000}
.esp-dev-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));grid-auto-rows:max-content;align-content:start;gap:12px}
.esp-dev-card .esp-board-photo{align-self:center}
.esp-dev-card{display:flex;flex-direction:column;gap:6px;padding:10px;border:1px solid #cfd8d8;border-radius:10px;background:#fff;box-sizing:border-box;min-width:0}
.esp-dev-card.esp-dev-selected{border:2px solid #c0561a;padding:9px}
.esp-dev-list .esp-dev-card{border-radius:0;border:0;border-bottom:1px solid #ddd;padding:8px 0}
.esp-dev-list .esp-board-photo{width:64px!important}
/* phones: photo left, text right, so several boards fit on the screen */
@media (max-width:520px){.esp-dev-grid .esp-dev-card{flex-direction:row;align-items:flex-start;gap:10px}.esp-dev-card .esp-board-photo{width:96px!important;align-self:flex-start}}
body.high-contrast .esp-dev-card{border:2px solid #000}
.esp-dev-card:focus-within{outline:2px solid #ffb300}
`;

/** Adds the style sheet (once). */
export function injectBadgeStyle(): void {
    if (document.getElementById("esp-badge-style")) return;
    const style = document.createElement("style");
    style.id = "esp-badge-style";
    style.textContent = CSS;
    document.head.appendChild(style);
}

/** One option set for badgeRow. */
export interface BadgeRowOptions {
    /** Smaller badges (project chip, strip). */
    compact?: boolean;
    /** Element id of a badge (e.g. `esp-dev-badge-mqtt-<device>`); no ids when omitted. */
    idFor?: (badge: BadgeId) => string;
    /** Makes the badges buttons; called with the badge and its state. */
    onClick?: (badge: BadgeId, state: BadgeState) => void;
    /** The badge the user pinned for uploads (outlined). */
    preferred?: BadgeId | null;
}

/** The glyph in front of the badge text. */
const GLYPH: { [s in BadgeState]: string } = { online: "\u25CF", configured: "\u2713", none: "+", unsupported: "" };

/** Builds the badge row for the given (already filtered) badges. */
export function badgeRow(badges: { badge: BadgeId; state: BadgeState }[], o: BadgeRowOptions = {}): HTMLElement {
    injectBadgeStyle();
    const row = document.createElement("span");
    row.className = "esp-badge-row" + (o.compact ? " esp-badge-compact" : "");
    for (const { badge, state } of badges) {
        const b = document.createElement(o.onClick ? "button" : "span");
        if (b instanceof HTMLButtonElement) b.type = "button";
        const text = badgeText(badge, state) + (o.preferred === badge ? " (used first for uploads)" : "");
        b.className = `esp-badge esp-badge-${state}` + (o.preferred === badge ? " esp-badge-preferred" : "");
        if (o.idFor) b.id = o.idFor(badge);
        b.dataset.state = state;
        b.title = text;
        b.setAttribute("aria-label", text);
        b.textContent = `${GLYPH[state]} ${BADGE_LABELS[badge]}`;
        if (o.onClick) b.addEventListener("click", ev => { ev.stopPropagation(); o.onClick!(badge, state); });
        row.append(b);
    }
    return row;
}
