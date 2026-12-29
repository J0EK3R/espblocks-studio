// project-cards.ts - a "Rename" (pencil) and a "Delete" (trash) button on every project card of the home page.
//
// How the buttons get there: PXT renders the cards with React and puts no project id into the DOM. A watcher
// (MutationObserver) therefore looks at every `.carouselitem` that holds a project card, reads the card's React props
// (`projectId` and the project header `scr`, which must carry the SAME id) and adds a small button row as a SIBLING of the
// card (no button inside the card's own role=button element). When the cards are re-rendered the row is re-created; when the
// id cannot be determined for certain no row is shown at all. The id (never the name or the position) names the target.
//
// How a project is changed: PXT's workspace module is not a public API (an undocumented hook exists, its use comes with task 222),
// so PXT's own path for the OPEN project is used:
// open the project by its id, check that the editor really holds that id, then
//   - delete: projectView.removeProject() (PXT's confirm question is answered by us after our own confirmation),
//   - rename: projectView.updateHeaderNameAsync() (changes the header name AND the name in pxt.json),
// and finally return to the home page. A full-window "please wait" layer hides the editor in between. The board that
// the opened project selects is put back afterwards, so New Project keeps using the board chosen before.

import { DialogButton, el, openDialog, showBusy } from "./card-dialog";
import { toast } from "./gitstore/ui-common";

/** The short answer to a click while another card action runs. */
const BUSY_TEXT = "Another action is still running. Try again in a moment.";

/** The part of the PXT project view this module uses (state.header is the project open in the editor). */
interface ProjectViewLike {
    state: { header?: { id: string; name: string } | null };
    openProjectByHeaderIdAsync(id: string): Promise<void>;
    removeProject(): void;
    updateHeaderNameAsync(name: string): Promise<void>;
    saveProjectAsync(): Promise<void>;
    openHome(): void;
}

/** What is known for certain about one card. */
export interface CardInfo {
    id: string;
    name: string;
    /** Last change, seconds since 1970 (PXT's modificationTime). */
    time: number;
}

/** How long to wait for PXT to finish a step (open, confirm question, return home), in milliseconds. */
const STEP_TIMEOUT = 20000;

let projectView: ProjectViewLike;
/** Ids of projects deleted in this session. PXT keeps listing a deleted project until its list is reloaded; the card stays hidden. */
const deletedIds = new Set<string>();
/** How long PXT caches the project list (its `headers:` data expires after 5 s) plus a safety margin. */
const LIST_REFRESH_MS = 5400;
let working = false;
let pendingSync = false;
/** Adds more controls to a card's button row (the repository storage adds its cloud button here). */
type CardDecorator = (row: HTMLElement, info: CardInfo) => void;
let decorator: CardDecorator | null = null;
/** Runs at the end of every watcher pass (the repository storage keeps its group of cards on the home page up to date there). */
let homeHook: (() => void) | null = null;
/**
 * Runs the delete question of a project that is stored in the repository (the repository storage sets it). `deleteLocal` deletes the
 * project on this device (busy layer, PXT's own path) and resolves true when it worked; on failure it shows an error box with the
 * given title and lead sentence. The flow returns null when it does not apply (the normal question follows), a sentence when the normal
 * question should follow with that sentence added, or a promise of true when it handled everything itself.
 */
export type DeleteFlow = (info: CardInfo, deleteLocal: (errorTitle: string, lead?: string) => Promise<boolean>) => Promise<boolean | string | null> | null;
let deleteFlow: DeleteFlow | null = null;
/** True while a delete question or flow is on the screen or running (a second click on a trash button does nothing). */
let asking = false;

/** Pencil and trash icons (24x24, drawn with the current text colour). */
const ICON_EDIT = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="currentColor" d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25zM20.7 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>';
export const ICON_TRASH = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><path fill="currentColor" d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>';

/** Adds the style sheet of the card buttons (once). */
function injectStyle(): void {
    const css = `
.carouselitem[data-esp-actions]{position:relative}
.carouselitem[data-esp-gone]{display:none!important}
/* The name gets the full card width on one line; a long name is cut with an ellipsis (the full name is the card's tooltip and its
   accessible name). The buttons sit in the middle of the card, so nothing covers the name. */
.carouselitem[data-esp-actions]>.ui.card .content{box-sizing:border-box}
.carouselitem[data-esp-actions]>.ui.card .content .header{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* The row is an overlay with exactly the box of the card (set by placeRow), so the 8 px inner margin holds at rest and on hover.
   Above PXT's hovered card (z-index 5), below dialogs (2147483000) and our header bar (1000). Only the buttons take pointer events. */
.esp-card-actions{position:absolute;z-index:6;display:flex;justify-content:flex-end;align-items:center;gap:12px;padding:0 8px;box-sizing:border-box;pointer-events:none;transition:transform .1s}
.esp-card-actions button{pointer-events:auto}
/* PXT scales the hovered card (1.1). The pointer over one of our buttons is no longer over the card, so the item decides: card and
   row grow together while the pointer or the keyboard focus is anywhere in the item (no flicker on the way to a button). */
.carouselitem[data-esp-actions]:is(:hover,:focus-within)>.ui.card{transform:scale(1.1);z-index:5}
.carouselitem[data-esp-actions]:is(:hover,:focus-within)>.esp-card-actions{transform:scale(1.1)}
.esp-card-actions button{width:40px;height:40px;padding:0;display:flex;align-items:center;justify-content:center;border-radius:8px;
 border:1px solid #b0bec5;background:#fff;color:#37474f;cursor:pointer}
.esp-card-actions button.esp-card-delete{color:#c62828;border-color:#c62828}
/* Phone: PXT slides the cards sideways and cuts the second one off at the window edge, which hides the buttons. The project
   cards are laid out as a column of full-width cards instead (the arrows are not needed then). */
@media (max-width:600px){
.carouselouter:has(.newprojectcard) .carouselbody{width:calc(100vw - 40px)!important;min-width:0!important;max-width:100%!important;margin-left:0!important;display:flex;flex-wrap:wrap;gap:12px;box-sizing:border-box}
.carouselouter:has(.newprojectcard) .carouselcontainer{height:auto!important;overflow:visible!important}
.carouselouter:has(.newprojectcard) .carouselarrow{display:none!important}
.carouselouter:has(.newprojectcard) .carouselitem{position:relative!important;left:auto!important;top:auto!important;flex:1 1 100%;width:100%!important}
.carouselouter:has(.newprojectcard) .carouselitem>.ui.card{width:100%!important;box-sizing:border-box}
}
body.high-contrast .esp-card-actions button{background:#000;color:#fff;border:2px solid #fff}
body.high-contrast .esp-card-actions button.esp-card-delete{color:#ff8a80}`;
    const style = document.createElement("style");
    style.id = "esp-card-style";
    style.textContent = css;
    document.head.appendChild(style);
}

/**
 * The name the card shows right now. PXT refreshes the shown name of a renamed project at once but keeps the old name in the
 * card's props until the list is reloaded, so the label is read from the DOM (text only; the id never comes from here).
 */
function shownName(card: Element): string | null {
    const header = card.querySelector(".content .header");
    if (!header) return null;
    const copy = header.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".tags").forEach(t => t.remove());
    return copy.textContent;
}

/**
 * Reads the project id of a card from its React props. Returns null unless a fiber carries `projectId` AND a header `scr` whose
 * id is the same string (and the project is not a GitHub project, which PXT does not rename here).
 */
export function cardInfo(card: Element): CardInfo | null {
    const key = Object.keys(card).find(k => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
    if (!key) return null;
    let fiber = (card as any)[key];
    for (let depth = 0; fiber && depth < 8; depth++, fiber = fiber.return) {
        const p = fiber.memoizedProps;
        if (p && typeof p.projectId === "string" && p.scr && p.scr.id === p.projectId && p.projectId && !p.scr.githubId) {
            return { id: p.projectId, name: shownName(card) ?? String(p.scr.name || ""), time: Number(p.scr.modificationTime) || 0 };
        }
    }
    return null;
}

/** The project id of a card or null (same rule as cardInfo). */
function cardId(card: Element): string | null {
    return cardInfo(card)?.id || null;
}

/** Text of a time stamp for the confirmation ("Dec 29, 2026, 6:22 PM"). */
export function when(seconds: number): string {
    if (!seconds) return "unknown";
    return new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** The name as shown to people (PXT shows "Untitled" for an empty one). */
function shown(name: string): string {
    return name || "Untitled";
}

/** Makes one icon button. */
function actionButton(kind: "edit" | "delete", label: string, id: string): HTMLButtonElement {
    const b = el("button", "esp-card-" + kind);
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.title = label;
    b.dataset.projectId = id;
    b.innerHTML = kind === "edit" ? ICON_EDIT : ICON_TRASH;   // constant markup, no project data
    return b;
}

/** Waits until `test` returns a truthy value (polling), or throws after STEP_TIMEOUT. */
async function until<T>(test: () => T | null | undefined | false, what: string): Promise<T> {
    const end = Date.now() + STEP_TIMEOUT;
    for (;;) {
        const v = test();
        if (v) return v;
        if (Date.now() > end) throw new Error(what);
        await new Promise(r => setTimeout(r, 50));
    }
}

/** True when the home page is shown and the project list has been rendered. */
function homeShown(): boolean {
    return !projectView.state.header && !!document.querySelector(".newprojectcard");
}

/**
 * Asks PXT's project list to re-render once its cached list has expired, so deleted projects drop out and renamed ones carry
 * their new name in the props. Re-rendering is React's public forceUpdate on the component that renders the cards.
 */
function refreshListLater(): void {
    setTimeout(() => {
        const anchor = document.querySelector(".newprojectcard");
        const key = anchor && Object.keys(anchor).find(k => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
        if (!homeShown()) return;
        // every data component above the card (the carousel and the project list that reads the headers) renders again
        for (let fiber = key ? (anchor as any)[key] : null; fiber; fiber = fiber.return) {
            const node = fiber.stateNode;
            if (node && typeof node.getData === "function" && typeof node.forceUpdate === "function") node.forceUpdate();
        }
    }, LIST_REFRESH_MS);
}

/**
 * Runs `work` with the project `id` open in the editor (PXT's own path), then returns home. Refuses to continue when the
 * editor holds another project. The board selection is restored.
 */
async function withOpenProject(id: string, work: (name: string) => Promise<void>): Promise<void> {
    const board = pxt.hwVariant;
    const opening = projectView.openProjectByHeaderIdAsync(id);
    try {
        await Promise.race([opening, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("The project could not be opened.")), STEP_TIMEOUT))]);
        const header = await until(() => (projectView.state.header && projectView.state.header.id === id) ? projectView.state.header : null,
            "The project could not be opened.");
        await work(header.name);
    } catch (e) {
        // an open that finishes late must not leave the user in the editor
        opening.then(() => { if (projectView.state.header) projectView.openHome(); }, () => undefined);
        if (projectView.state.header) projectView.openHome();
        await until(homeShown, "Could not return to the project list.").catch(() => undefined);
        throw e;
    } finally {
        if (board && pxt.hwVariant !== board) pxt.setHwVariant(board);
    }
}

/** Deletes the project `id` through PXT's removeProject(); answers PXT's own question (we asked already). */
async function deleteProject(id: string): Promise<void> {
    await withOpenProject(id, async name => {
        const hide = document.createElement("style");
        hide.textContent = ".coredialog,.ReactModal__Overlay{visibility:hidden!important}";   // PXT's question stays invisible
        document.head.appendChild(hide);
        try {
            projectView.removeProject();
            await until(() => document.querySelector(".coredialog"), "PXT did not ask to delete the project.");
            // click only when there is exactly one dialog and it is PXT's "delete this project" question for this very project
            const dialogs = document.querySelectorAll(".coredialog");
            const title = dialogs.length === 1 ? dialogs[0].querySelector(".header-title")?.textContent : null;
            const ok = dialogs.length === 1 && title === `Would you like to delete '${name}'?` ? dialogs[0].querySelector<HTMLButtonElement>("button.red") : null;
            if (!ok) throw new Error("PXT showed an unexpected dialog; nothing was deleted.");
            ok.click();
            await until(homeShown, "Could not return to the project list.");
        } finally {
            hide.remove();
        }
    });
    deletedIds.add(id);
    sync();                                                // the card must be gone before the busy layer is lifted, not one frame later
    refreshListLater();
    scheduleSync();
}

/** Renames the project `id` through PXT's updateHeaderNameAsync (header name and pxt.json) and returns home. */
async function renameProject(id: string, name: string): Promise<void> {
    await withOpenProject(id, async () => {
        await projectView.updateHeaderNameAsync(name);
        await projectView.saveProjectAsync();
        if (!projectView.state.header || projectView.state.header.name !== name) throw new Error("The name was not saved.");
        projectView.openHome();
        await until(homeShown, "Could not return to the project list.");
    });
    refreshListLater();
}

/** Shows an error box; `lead` is a sentence above the error text. */
async function showError(title: string, e: unknown, lead = ""): Promise<void> {
    const body = [el("p", "", String((e && (e as Error).message) || e))];
    if (lead) body.unshift(el("p", "", lead));
    await openDialog({ id: "esp-card-error", title, body, role: "alertdialog", buttons: [{ label: "OK", kind: "primary", result: "ok", initialFocus: true }] }).result;
}

/** Runs `action` once at a time, behind the busy layer; failures become an error box. Resolves true when the action worked. */
async function guarded(busyText: string, errorTitle: string, action: () => Promise<void>, lead = ""): Promise<boolean> {
    if (working) { toast(BUSY_TEXT); return false; }
    working = true;
    const hideBusy = showBusy(busyText);
    try {
        await action();
        hideBusy();
        return true;
    } catch (e) {
        hideBusy();
        await showError(errorTitle, e, lead);
        return false;
    } finally {
        working = false;
        scheduleSync();
    }
}

/** The delete question and, after "Delete", the deletion. A project stored in the repository goes through the delete flow first. */
async function onDelete(info: CardInfo): Promise<void> {
    if (working || asking) { toast(BUSY_TEXT); return; }
    asking = true;
    try {
        const deleteLocal = (errorTitle: string, lead?: string) => guarded("Deleting the project\u2026", errorTitle, () => deleteProject(info.id), lead);
        const flow = deleteFlow ? deleteFlow(info, deleteLocal) : null;
        const outcome = flow ? await flow : null;
        if (outcome === true) return;
        await askAndDelete(info, typeof outcome === "string" ? outcome : null, deleteLocal);
    } finally {
        asking = false;
    }
}

/** The plain question (device only) with an optional extra sentence. */
async function askAndDelete(info: CardInfo, note: string | null, deleteLocal: (errorTitle: string) => Promise<boolean>): Promise<void> {
    const name = el("p");
    name.append("Project ", el("strong", "", `\u201c${shown(info.name)}\u201d`), `, last changed ${when(info.time)}.`);
    const buttons: DialogButton[] = [
        { label: "Cancel", kind: "plain", result: "cancel", initialFocus: true },
        { label: "Delete", kind: "danger", result: "delete" }
    ];
    const body = [name, el("p", "", "This cannot be undone.")];
    if (note) body.push(el("p", "esp-dlg-note", note));
    const r = await openDialog({ id: "esp-delete-dialog", title: "Delete this project?", body, buttons }).result;
    if (r === "delete") await deleteLocal("The project could not be deleted");
}

/** The rename dialog and, after "Save", the rename. */
async function onRename(info: CardInfo): Promise<void> {
    if (working) { toast(BUSY_TEXT); return; }
    const input = el("input");
    input.type = "text";
    input.value = info.name;
    input.setAttribute("aria-label", "Project name");
    input.autocomplete = "off";
    const hint = el("div", "esp-dlg-hint");
    hint.setAttribute("aria-live", "polite");
    const wanted = () => input.value.trim();
    const handle = openDialog({
        id: "esp-rename-dialog", title: "Rename project", top: true, body: [input, hint], focusElement: input,
        buttons: [
            { label: "Cancel", kind: "plain", result: "cancel" },
            { label: "Save", kind: "primary", result: "save", enabled: () => wanted().length > 0 }
        ],
        onEnter: () => wanted().length > 0 ? "save" : null
    });
    input.addEventListener("input", () => { hint.textContent = wanted() ? "" : "Enter a name."; handle.refresh(); });
    const r = await handle.result;
    const name = wanted();
    if (r !== "save" || !name || name === info.name) return;
    await guarded("Renaming the project\u2026", "The project could not be renamed", () => renameProject(info.id, name));
}

/** Gives the card the full project name as tooltip (the visible name may be cut with an ellipsis). */
function setTooltip(card: Element, name: string): void {
    const text = shown(name);
    if (card.getAttribute("title") !== text) card.setAttribute("title", text);
}

/** Adds, updates or removes the button row of one carousel item. */
function syncItem(item: HTMLElement): void {
    const card = item.querySelector(":scope > .ui.card.file");
    const info = card && !card.closest(".modal,[role=dialog]") ? cardInfo(card) : null;
    const row = item.querySelector<HTMLElement>(":scope > .esp-card-actions");
    const gone = !!card && !!cardId(card) && deletedIds.has(cardId(card)!);
    if (gone) item.setAttribute("data-esp-gone", ""); else item.removeAttribute("data-esp-gone");
    if (!info || gone) {
        row?.remove();
        item.removeAttribute("data-esp-actions");
        return;
    }
    const label = shown(info.name);
    setTooltip(card!, info.name);
    if (row && row.dataset.projectId === info.id && row.dataset.projectName === info.name) { placeRow(row, card as HTMLElement); decorate(item, row, info); return; }
    row?.remove();
    const fresh = el("div", "esp-card-actions");
    fresh.dataset.projectId = info.id;
    fresh.dataset.projectName = info.name;
    const edit = actionButton("edit", `Rename project ${label}`, info.id);
    const del = actionButton("delete", `Delete project ${label}`, info.id);
    // the id is read from the card again at click time; a mismatch (re-used DOM node) does nothing
    const live = (): CardInfo | null => {
        const now = cardInfo(card!);
        return now && now.id === info.id && item.contains(card) ? now : null;
    };
    edit.addEventListener("click", () => { const now = live(); if (now) void onRename(now); });
    del.addEventListener("click", () => { const now = live(); if (now) void onDelete(now); });
    fresh.append(edit, del);
    item.setAttribute("data-esp-actions", "");
    item.appendChild(fresh);
    placeRow(fresh, card as HTMLElement);
    decorate(item, fresh, info);
}

/** Lets the decorator extend the row (the cloud button of the repository storage is part of the same overlay). */
function decorate(item: HTMLElement, row: HTMLElement, info: CardInfo): void {
    decorator?.(row, info);
}

/** Gives the row exactly the box of its card inside the item (the card may be narrower or wider than the item, e.g. on a phone). */
function placeRow(row: HTMLElement, card: HTMLElement): void {
    const box = { left: card.offsetLeft + "px", top: card.offsetTop + "px", width: card.offsetWidth + "px", height: card.offsetHeight + "px" };
    Object.assign(row.style, box);
}

/** One watcher pass over all carousel items (idempotent). */
function sync(): void {
    pendingSync = false;
    document.querySelectorAll<HTMLElement>(".carouselitem").forEach(syncItem);
    runHomeHook();
    // rows whose item lost its card (a re-render replaced the card inside the same item)
    document.querySelectorAll<HTMLElement>(".esp-card-actions").forEach(r => {
        if (!r.parentElement || !r.parentElement.querySelector(":scope > .ui.card.file")) r.remove();
    });
}

/** Calls the home hook; a failing hook must never stop the card buttons, so its error only goes to the console. */
function runHomeHook(): void {
    try { homeHook?.(); } catch (e) { console.error("home hook failed", e); }
}

/** Schedules one pass for the next animation frame (several DOM changes are collapsed). */
function scheduleSync(): void {
    if (pendingSync) return;
    pendingSync = true;
    requestAnimationFrame(sync);
}

/** Registers the function that extends the button row of every card (called on every pass, must be idempotent). */
export function setCardDecorator(fn: CardDecorator): void {
    decorator = fn;
    scheduleSync();
}

/** Registers the function that runs at the end of every watcher pass (must be idempotent: it runs after every DOM change). */
export function setHomeHook(fn: () => void): void {
    homeHook = fn;
    scheduleSync();
}

/** True when the project was deleted through the card's trash button in this session (PXT may still list it for a few seconds). */
export function isDeleted(id: string): boolean {
    return deletedIds.has(id);
}

/** True when the home page (project list) is shown and not the editor. */
export function isHomeShown(): boolean {
    return !!projectView && homeShown();
}

/** Registers the delete flow of projects that are stored in the repository. */
export function setDeleteFlow(fn: DeleteFlow): void {
    deleteFlow = fn;
}

/** Runs the decorator again for all cards. */
export function redecorateCards(): void {
    scheduleSync();
}

/** Re-reads PXT's project list (a project was added, renamed or replaced from outside) and runs the decorator again. */
export function reloadCardList(): void {
    refreshListLater();
    scheduleSync();
}

/** Starts the watcher. `view` is PXT's project view. */
export function installProjectCards(view: unknown): void {
    projectView = view as ProjectViewLike;
    injectStyle();
    window.addEventListener("resize", scheduleSync);   // a new window size changes the card boxes (phone layout)
    new MutationObserver(scheduleSync).observe(document.body, { childList: true, subtree: true });
    scheduleSync();
}
