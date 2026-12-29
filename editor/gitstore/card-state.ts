// card-state.ts - the cloud button and the state badge on the project cards.
//
// project-cards.ts calls the decorator for every card on every pass. When the storage is connected, a third button (cloud,
// `.esp-card-sync`, 40 x 40 px like the pencil and the trash) is added to the card's button row. A small round or square badge on its
// corner shows the state with a SHAPE or glyph (arrow up / arrow down / "!" / check / cross / "?"), never only a colour;
// the full text is the button's label and tooltip ("Robot: changed here - tap to upload the changes"). The state of each project
// is computed asynchronously (it hashes the local files) and cached per project, modification time, name and repository read.

import { CardInfo, redecorateCards, setCardDecorator } from "../project-cards";
import { GitService } from "./service";
import { SyncState, stateAction, stateText } from "./state";

/** What the cards need from the controller. */
export interface CardHost {
    /** The service when the feature is available AND connected, else null (no cloud button then). */
    service(): GitService | null;
    /** The button was pressed. */
    act(info: CardInfo): void;
}

/** Badge glyph per state. */
const GLYPH: { [s: string]: string } = { notstored: "", uptodate: "\u2713", local: "\u2191", remote: "\u2193", conflict: "!", removed: "\u2715", unknown: "?" };

/** Cloud icon (24x24, outline). */
const ICON_CLOUD = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="currentColor" d="M19.35 10.04A7.49 7.49 0 0 0 12 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 0 0 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM19 18H6c-2.21 0-4-1.79-4-4 0-2.05 1.53-3.76 3.56-3.97l1.07-.11.5-.95A5.469 5.469 0 0 1 12 6c2.62 0 4.88 1.86 5.39 4.43l.3 1.5 1.53.11A2.98 2.98 0 0 1 22 15c0 1.65-1.35 3-3 3z"/></svg>';

const rechecks = new Set<string>();
const states = new Map<string, { key: string; state: SyncState; busy: boolean }>();
let host: CardHost;

/** The cache key: anything that can change the state. */
function keyOf(svc: GitService, info: CardInfo): string {
    const link = svc.map.get(info.id);
    // the live modification time of the project (the card's own copy of it is only refreshed with PXT's list, up to 5 s late)
    const live = svc.work.list().find(p => p.id === info.id);
    return [info.id, live ? live.time : info.time, live ? live.name : info.name, svc.listing ? svc.listing.checkedAt : 0, link ? link.baseTree : "-"].join("|");
}

/** Starts the computation of a card's state when the cached value is out of date. */
function ensureState(svc: GitService, info: CardInfo): { state: SyncState; busy: boolean } {
    const key = keyOf(svc, info);
    const have = states.get(info.id);
    if (have && have.key === key) return have;
    const entry = { key, state: have ? have.state : ("unknown" as SyncState), busy: true };
    states.set(info.id, entry);
    svc.stateOf(info.id).then(s => { entry.state = s; entry.busy = false; redecorateCards(); }, () => { entry.state = "unknown"; entry.busy = false; redecorateCards(); });
    const live = svc.work.list().find(p => p.id === info.id);
    recheckSoon(info.id, live ? live.time : info.time);
    return entry;
}

/**
 * PXT's modification time has whole seconds, so an edit in the same second as the last computation leaves the cache key
 * unchanged. A project touched in the last few seconds is therefore computed again shortly after (the content decides,
 * not the time stamp); older projects cost nothing.
 */
function recheckSoon(id: string, timeSeconds: number): void {
    if (Date.now() - timeSeconds * 1000 > 3000 || rechecks.has(id)) return;
    rechecks.add(id);
    setTimeout(() => { rechecks.delete(id); states.delete(id); redecorateCards(); }, 1500);
}

/** Forgets every cached state (after an action or a refresh). */
export function invalidateCardStates(): void {
    states.clear();
    redecorateCards();
}

/** Adds or updates the cloud button of one card row; removes it when the storage is not connected. */
function decorate(row: HTMLElement, info: CardInfo): void {
    const svc = host.service();
    let button = row.querySelector<HTMLButtonElement>(".esp-card-sync");
    if (!svc) { button?.remove(); return; }
    if (!button) {
        button = document.createElement("button");
        button.type = "button";
        button.className = "esp-card-sync";
        button.dataset.projectId = info.id;
        button.innerHTML = ICON_CLOUD + '<span class="esp-sync-badge" aria-hidden="true"></span>';   // constant markup, no project data
        const b = button;
        b.addEventListener("click", () => host.act({ ...(b as any)._info }));
        row.appendChild(button);
    }
    (button as any)._info = info;
    const entry = ensureState(svc, info);
    const state = entry.state;
    const label = `${info.name || "Untitled"}: ${stateText(state)} - tap to ${stateAction(state)}`;
    if (button.dataset.state !== state) button.dataset.state = state;
    if (button.getAttribute("aria-label") !== label) { button.setAttribute("aria-label", label); button.title = label; }
    const badge = button.querySelector(".esp-sync-badge")!;
    const glyph = GLYPH[state] || "";
    if (badge.textContent !== glyph) badge.textContent = glyph;
}

/** Installs the decorator. */
export function installCardMarks(h: CardHost): void {
    host = h;
    setCardDecorator(decorate);
}
