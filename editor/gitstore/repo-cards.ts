// repo-cards.ts - the projects of the connected repository as a group of cards on the home page.
//
// Where: a plain `div#esp-repo-cards` placed right AFTER PXT's "My Projects" carousel (`.carouselouter` that holds the New Project
// card). It is not part of PXT's sliding carousel: that is React-owned and absolutely positioned. The group is a wrapping grid, so
// a phone simply gets one column.
//
// How it stays correct: project-cards.ts calls `updateRepoCards` at the end of every watcher pass (after every DOM change). The
// function is idempotent: it re-inserts the container when PXT dropped it, removes it when the home page is not shown, and rebuilds
// the cards only when the signature (what the cards depend on) changed. Our own DOM changes therefore cause one more pass but no
// rebuild and no loop. Nothing here throws into PXT: the caller guards the hook, and a missing anchor just means "no group".
//
// What the cards show: only text set with textContent (names come from the repository and are untrusted). Opening goes through the
// host (`openFolder` -> GitService.openRemote), which does all the checks; this file never installs anything itself.

import { el } from "../card-dialog";
import { ICON_TRASH, isDeleted, isHomeShown } from "../project-cards";
import { RepoCard, cardsFor } from "./repo-cards-model";
import { GitService } from "./service";
import { boardTitle, clock } from "./ui-common";

/** What went wrong with the last read, as far as the cards care. */
export type ReadProblem = "unreachable" | "token" | null;

/** What the cards need from the controller (index.ts). */
export interface RepoCardsHost {
    /** The service when the feature works and is connected, else null (no group). */
    service(): GitService | null;
    repoName(): string;
    /** The check mark of the Repository dialog. */
    enabled(): boolean;
    /** State of the background read. */
    reading(): boolean;
    problem(): ReadProblem;
    /** Opens a repository project (same path as "Open" in the dialog). */
    open(folder: string): Promise<unknown>;
    /** The trash button of a card: asks and deletes the project's folder in the repository (index.ts, delete-flow.ts). */
    remove(folder: string): Promise<unknown>;
    /** Reads the repository again (silently: errors become the note of the group). */
    refresh(): void;
    /** Called on every pass while the group could be shown; lets the controller re-read after a minute. */
    homeSeen(): void;
}

/** Cloud icon (24x24, outline), constant markup. */
const ICON_CLOUD = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="currentColor" d="M19.35 10.04A7.49 7.49 0 0 0 12 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 0 0 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM19 18H6c-2.21 0-4-1.79-4-4 0-2.05 1.53-3.76 3.56-3.97l1.07-.11.5-.95A5.469 5.469 0 0 1 12 6c2.62 0 4.88 1.86 5.39 4.43l.3 1.5 1.53.11A2.98 2.98 0 0 1 22 15c0 1.65-1.35 3-3 3z"/></svg>';

let host: RepoCardsHost;
let container: HTMLElement | null = null;
/** Signature of what the container shows now. */
let shownSignature = "";
/** True while an open is running: a second click or key press (double click) does nothing. */
let opening = false;
let styleAdded = false;

/** Adds the style sheet (once). */
function addStyle(): void {
    if (styleAdded) return;
    styleAdded = true;
    const css = `
/* the side padding follows PXT's own heading ("My Projects"): 20 px phone, 40 px tablet, 60 px wide (Semantic UI breakpoints) */
#esp-repo-cards{margin:8px 0 24px;padding:0 60px;box-sizing:border-box;clear:both}
@media (max-width:991px){#esp-repo-cards{padding:0 40px}}
@media (max-width:767px){#esp-repo-cards{padding:0 20px}}
#esp-repo-cards .esp-rc-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;margin:0 0 10px}
#esp-repo-cards .esp-rc-title{margin:0;font:bold 20px/1.3 sans-serif;color:#263238;overflow-wrap:anywhere}
#esp-repo-cards .esp-rc-small{min-height:40px;min-width:80px;padding:4px 12px;border-radius:8px;border:2px solid #455a64;background:#fff;color:#1b2a2a;font:bold 14px sans-serif;cursor:pointer}
#esp-repo-cards .esp-rc-small:disabled{opacity:.6;cursor:default}
#esp-repo-cards .esp-rc-note{margin:4px 0 10px;font:14px/1.4 sans-serif;color:#455a64;overflow-wrap:anywhere}
#esp-repo-cards .esp-rc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
/* solid border = local project, DASHED border + cloud + the words "In repository" = a project that is only in the repository */
#esp-repo-cards .esp-rc-card{display:flex;flex-direction:column;gap:4px;min-height:96px;padding:10px 12px;box-sizing:border-box;border:2px dashed #455a64;border-radius:8px;background:#eceff1;color:#1b2a2a;cursor:pointer}
#esp-repo-cards .esp-rc-label{display:flex;align-items:center;gap:6px;font:bold 13px sans-serif;color:#37474f}
#esp-repo-cards .esp-rc-name{font:bold 16px/1.3 sans-serif;overflow-wrap:anywhere}
#esp-repo-cards .esp-rc-sub{font:13px/1.3 sans-serif;color:#455a64;overflow-wrap:anywhere}
#esp-repo-cards .esp-rc-actions{display:flex;align-items:center;gap:12px;margin-top:auto}
#esp-repo-cards .esp-rc-trash{width:40px;height:40px;padding:0;display:flex;align-items:center;justify-content:center;border-radius:8px;border:1px solid #c62828;background:#fff;color:#c62828;cursor:pointer}
#esp-repo-cards .esp-rc-open{min-height:40px;min-width:80px;padding:4px 14px;border-radius:8px;border:2px solid #00796b;background:#00796b;color:#fff;font:bold 14px sans-serif;cursor:pointer}
#esp-repo-cards .esp-rc-card:hover{background:#e0e6ea}
#esp-repo-cards button:focus-visible{outline:3px solid #ffb300;outline-offset:2px}
body.high-contrast #esp-repo-cards .esp-rc-title,body.high-contrast #esp-repo-cards .esp-rc-note,body.high-contrast #esp-repo-cards .esp-rc-sub{color:#fff}
body.high-contrast #esp-repo-cards .esp-rc-card{background:#000;border-color:#fff;color:#fff}
body.high-contrast #esp-repo-cards .esp-rc-card:hover{background:#1a1a1a}
body.high-contrast #esp-repo-cards .esp-rc-label{color:#ffeb3b}
body.high-contrast #esp-repo-cards .esp-rc-small{background:#000;color:#fff;border-color:#fff}
body.high-contrast #esp-repo-cards .esp-rc-trash{background:#000;color:#ff8a80;border:2px solid #fff}
body.high-contrast #esp-repo-cards .esp-rc-open{background:#ffeb3b;color:#000;border-color:#fff}
@media (max-width:600px){#esp-repo-cards .esp-rc-grid{grid-template-columns:1fr}}`;
    const style = document.createElement("style");
    style.id = "esp-rc-style";
    style.textContent = css;
    document.head.appendChild(style);
}

/** PXT's "My Projects" carousel (the one with the New Project card), or null. */
function anchorOf(): HTMLElement | null {
    return document.querySelector<HTMLElement>(".carouselouter:has(.newprojectcard)");
}

/** Removes the group (and forgets what it showed). */
function removeGroup(): void {
    container?.remove();
    container = null;
    shownSignature = "";
}

/** Opens a repository project once; a second call while the first runs (double click) is ignored. */
async function openOnce(folder: string): Promise<void> {
    if (opening) return;
    opening = true;
    try { await host.open(folder); } finally { opening = false; }
}

/** True while the trash dialog of a card runs: a second click does nothing. */
let removing = false;

/** Deletes a repository project once; a second call while the first runs is ignored. */
async function removeOnce(folder: string): Promise<void> {
    if (removing) return;
    removing = true;
    try { await host.remove(folder); } finally { removing = false; }
}

/** One card. Every text goes in with textContent. */
function cardNode(c: RepoCard): HTMLElement {
    const name = c.name || "Untitled";
    const card = el("div", "esp-rc-card");
    card.dataset.folder = c.folder;
    const label = el("div", "esp-rc-label");
    const icon = el("span");
    icon.innerHTML = ICON_CLOUD;                                   // constant markup, no project data
    label.append(icon, el("span", "", "In repository"));
    const sub = [boardTitle(c.board), "not on this device"].filter(Boolean).join(" - ");
    const open = el("button", "esp-rc-open", "Open");
    open.type = "button";
    open.setAttribute("aria-label", `Open ${name} from the repository`);
    // one handler on the card: a click on the button bubbles to it, Enter / Space on the button arrive as a click too
    card.addEventListener("click", () => { void openOnce(c.folder); });
    // the trash button is the only way to delete in the repository from here; its click must not open the project
    const trash = el("button", "esp-rc-trash");
    trash.type = "button";
    trash.setAttribute("aria-label", `Delete ${name} from the repository`);
    trash.title = `Delete ${name} from the repository`;
    trash.innerHTML = ICON_TRASH;                                  // constant markup, no project data
    trash.addEventListener("click", ev => { ev.stopPropagation(); void removeOnce(c.folder); });
    const actions = el("div", "esp-rc-actions");
    actions.append(open, trash);
    card.append(label, el("div", "esp-rc-name", name), el("div", "esp-rc-sub", sub), actions);
    card.title = `${name} (in the repository, not on this device)`;
    return card;
}

/** What the group should show now: null = no group at all. */
interface View {
    cards: RepoCard[];
    heading: string;
    note: string;
    more: number;
    canRefresh: boolean;
}

/** Decides what to show from the service state. */
function viewOf(svc: GitService): View | null {
    const problem = host.problem();
    const listing = svc.listing;
    const repo = host.repoName();
    if (problem === "token") return { cards: [], heading: `In the repository: ${repo}`, note: "The token no longer works. Open Repository to connect again.", more: 0, canRefresh: false };
    const live = new Set(svc.work.list().map(p => p.id).filter(id => !isDeleted(id)));
    const set = cardsFor(listing, id => svc.map.headerOf(id), id => live.has(id));
    let note = "";
    if (problem === "unreachable") note = listing ? `Repository not reachable, shown as of ${clock(listing.checkedAt)}.` : "Repository not reachable.";
    else if (!listing) note = "Reading the repository\u2026";
    if (!set.cards.length && !note) return null;
    const heading = `In the repository: ${repo}` + (set.cards.length && set.hidden ? ` (${set.hidden} not shown, see Repository)` : "");
    return { cards: set.cards, heading, note, more: set.more, canRefresh: true };
}

/** Builds the container's content. */
function build(target: HTMLElement, v: View): void {
    target.textContent = "";
    const head = el("div", "esp-rc-head");
    const title = el("h3", "esp-rc-title", v.heading);
    head.appendChild(title);
    if (v.canRefresh) {
        const refresh = el("button", "esp-rc-small", "Refresh");
        refresh.type = "button";
        refresh.disabled = host.reading();
        refresh.addEventListener("click", () => host.refresh());
        head.appendChild(refresh);
    }
    target.appendChild(head);
    if (v.note) {
        const note = el("div", "esp-rc-note", v.note);
        note.setAttribute("role", "status");
        target.appendChild(note);
    }
    if (v.cards.length) {
        const grid = el("div", "esp-rc-grid");
        for (const c of v.cards) grid.appendChild(cardNode(c));
        target.appendChild(grid);
    }
    if (v.more > 0) target.appendChild(el("div", "esp-rc-note", `and ${v.more} more in the Repository dialog`));
}

/** The text that decides whether the shown group is out of date. */
function signatureOf(v: View): string {
    return JSON.stringify([v.heading, v.note, v.more, v.canRefresh, host.reading(), v.cards.map(c => [c.folder, c.name, c.board])]);
}

/** Puts the container right after the anchor when it is not there (PXT may have re-rendered the page). */
function place(anchor: HTMLElement): HTMLElement {
    if (!container) {
        container = el("div");
        container.id = "esp-repo-cards";
        container.setAttribute("role", "region");
        container.setAttribute("aria-label", "Projects in the repository");
        shownSignature = "";
    }
    if (container.previousElementSibling !== anchor || container.parentElement !== anchor.parentElement) anchor.after(container);
    return container;
}

/** One idempotent pass: shows, updates or removes the group. Safe to call as often as needed. */
export function updateRepoCards(): void {
    const anchor = anchorOf();
    const svc = host.service();
    if (!anchor || !svc || !host.enabled() || !isHomeShown()) { removeGroup(); return; }
    host.homeSeen();
    const view = viewOf(svc);
    if (!view) { removeGroup(); return; }
    const target = place(anchor);
    const sig = signatureOf(view);
    if (sig === shownSignature) return;
    shownSignature = sig;
    build(target, view);
}

/** Installs the group (the style sheet; the watcher of project-cards.ts calls `updateRepoCards`). */
export function installRepoCards(h: RepoCardsHost): void {
    host = h;
    addStyle();
}
