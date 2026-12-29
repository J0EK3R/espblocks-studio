// header-bar.ts - ONE header bar that owns every custom control of the page header (Flash firmware, Board,
// Bluetooth, Radio, WiFi, ...) and the studio version label.
//
// Why: the controls used to be `position:fixed` with hard-coded pixel offsets and covered PXT's Blocks / JavaScript
// toggle on small screens. Now the bar measures the REAL free space of the PXT header (the gaps between the logo,
// the toggle and the icons on the right) and
//   1. shows the buttons in a row when they fit into the gap right of the logo,
//   2. else shows ONE compact "Device" menu button (touch friendly entries, keyboard and aria support),
//   3. else (very narrow) shows the menu as an icon only, in the widest gap that holds it.
// The version label lives in another free gap (or next to the buttons) and opens a small info box on click / tap.
// The layout is recomputed on resize, orientation change, DOM changes of the header (project open / close, label
// changes) and by a slow timer as a safety net.
//
// The buttons keep their own element ids (esp-flash-button, ...): other modules create them and hand them over with
// addHeaderButton(); the bar only moves them between the row and the menu, so listeners and ids stay intact.

import { STUDIO_VERSION } from "./version.generated";

/** A registered header control. */
interface Entry {
    button: HTMLButtonElement;
    /** Returns false while the control must not be offered (e.g. no project open, board without the transport). */
    visible: () => boolean;
}

/** A free horizontal gap of the PXT header, already reduced by the safety margin (page coordinates). */
interface Gap {
    start: number;
    end: number;
}

/** How the buttons are shown: in a row, as a "Device" menu button, or as an icon-only menu button. */
type Mode = "inline" | "menu" | "icon";

/** Space kept free between our controls and PXT's own header elements. */
const MARGIN = 8;
/** Space between two of our own controls. */
const SPACING = 6;
/** Smallest gap that is worth considering at all. */
const MIN_GAP = 24;
/** How often the layout is re-checked on top of the event driven updates. */
const POLL_MS = 500;

const entries: Entry[] = [];
let bar: HTMLElement;
let items: HTMLElement;
let menuButton: HTMLButtonElement;
let versionButton: HTMLButtonElement;
let versionInfo: HTMLElement;
let menuOpen = false;
let infoOpen = false;
let pendingLayout = false;

/** The one line the tooltip, the info box and the menu use for the version. */
function versionText(): string {
    return `ESPBlocks Studio v${STUDIO_VERSION.version} (commit ${STUDIO_VERSION.commit}, built ${STUDIO_VERSION.date})`;
}

/** Creates an element with an id, class and text in one call. */
function make<K extends keyof HTMLElementTagNameMap>(tag: K, id: string, className = "", text = ""): HTMLElementTagNameMap[K] {
    const e = document.createElement(tag);
    if (id) e.id = id;
    if (className) e.className = className;
    if (text) e.textContent = text;
    return e;
}

/** Adds the style sheet of the bar, the menu and the small fixes of PXT's own header (once). */
function injectStyle(): void {
    const css = `
#esp-header-bar{position:fixed;z-index:1000;display:flex;align-items:center;gap:${SPACING}px;box-sizing:border-box;white-space:nowrap}
#esp-header-items{display:flex;align-items:center;gap:${SPACING}px}
.esp-hb-item,#esp-header-menu-button{padding:6px 10px;border-radius:4px;border:0;color:#fff;font:bold 12px sans-serif;cursor:pointer;white-space:nowrap}
.esp-hb-item[hidden]{display:none!important}
#esp-header-menu-button.esp-hb-marked{box-shadow:inset 0 -4px 0 #ff8a3d}
#esp-header-menu-button{display:none;background:#37474f;min-width:36px;min-height:32px}
#esp-header-bar.esp-hb-menu #esp-header-menu-button{display:inline-block}
#esp-header-bar.esp-hb-menu #esp-header-items{display:none;position:fixed;flex-direction:column;align-items:stretch;gap:6px;padding:8px;
 background:#fff;border-radius:8px;box-shadow:0 4px 18px rgba(0,0,0,.35);min-width:220px;max-width:calc(100vw - 16px);overflow:auto;box-sizing:border-box}
#esp-header-bar.esp-hb-menu.esp-hb-open #esp-header-items{display:flex}
#esp-header-bar.esp-hb-menu .esp-hb-item{min-height:44px;padding:10px 14px;text-align:left;font-size:14px}
.esp-hb-versionrow{display:none;color:#4a5a5a;font:12px sans-serif;padding:4px 6px 0;white-space:normal}
#esp-header-bar.esp-hb-menu .esp-hb-versionrow{display:block}
#esp-version{position:fixed;z-index:1000;border:0;background:transparent;color:#4a5a5a;font:11px sans-serif;padding:6px 4px;min-height:32px;cursor:pointer;white-space:nowrap}
#esp-version-info{position:fixed;z-index:1001;display:none;background:#fff;color:#1b2a2a;font:13px/1.5 sans-serif;padding:10px 14px;border-radius:8px;
 box-shadow:0 4px 18px rgba(0,0,0,.35);box-sizing:border-box;max-width:calc(100vw - 16px)}
#esp-header-bar button:focus-visible,#esp-version:focus-visible{outline:3px solid #ffb300;outline-offset:2px}
/* PXT header fixes: the settings icon is white on our white header, and a stray "0" text node sits next to the home icon */
#mainmenu .right.menu{font-size:0}
#mainmenu .right.menu>*{font-size:16px}
#mainmenu #settings-menuitem{color:#3b3b3b}
/* High contrast theme: PXT keeps the header white there but paints the logo button black, which hides our dark logo */
body.high-contrast #mainmenu .common-button.logo-button{background:#fff!important}
/* The theme picker previews show a vendor logo image that PXT expects at /static/logo/ and that is not shipped */
[role=dialog] img[src*="Microsoft_logo"]{display:none}
/* "Choose your hardware": PXT crops the card picture to a 2:1 strip (cover); the board photos are 4:3 and must show completely */
.hardwaredialog .ui.card .imagewrapper,.hardwaredialog .ui.card .ui.cardimage{height:auto!important;aspect-ratio:4/3}
.hardwaredialog .ui.card .ui.cardimage{background-size:contain!important;background-position:center!important}`;
    const style = make("style", "esp-header-style", "", css);
    document.head.appendChild(style);
}

/** Builds the bar, the menu button and the version label (once). */
function buildBar(): void {
    injectStyle();
    bar = make("div", "esp-header-bar");
    items = make("div", "esp-header-items");
    menuButton = make("button", "esp-header-menu-button");
    menuButton.type = "button";
    menuButton.setAttribute("aria-haspopup", "menu");
    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute("aria-controls", items.id);
    menuButton.setAttribute("aria-label", "Device menu");
    applyMenuMark();
    menuButton.addEventListener("click", () => setMenuOpen(!menuOpen, true));
    const versionRow = make("div", "esp-header-versionrow", "esp-hb-versionrow", versionText());
    versionRow.setAttribute("role", "none");
    items.append(versionRow);
    bar.append(items, menuButton);

    versionButton = make("button", "esp-version", "", "v" + STUDIO_VERSION.version);
    versionButton.type = "button";
    versionButton.title = versionText();
    versionButton.setAttribute("aria-expanded", "false");
    versionButton.setAttribute("aria-controls", "esp-version-info");
    versionButton.addEventListener("click", () => setInfoOpen(!infoOpen));
    versionInfo = make("div", "esp-version-info");
    versionInfo.setAttribute("role", "dialog");
    versionInfo.setAttribute("aria-label", "Studio version");
    versionInfo.append(
        make("div", "", "", "ESPBlocks Studio"), make("div", "", "", "Version " + STUDIO_VERSION.version),
        make("div", "", "", "Commit " + STUDIO_VERSION.commit), make("div", "", "", "Built " + STUDIO_VERSION.date));
    document.body.append(bar, versionButton, versionInfo);
    installEvents();
    scheduleLayout();
}

/** Marks the menu button while an upload target is selected (the chip itself is inside the menu on small screens); null removes the mark. */
export function markMenu(text: string | null): void {
    menuMark = text;
    applyMenuMark();
}

/** Text of the mark (kept here because the menu button is created after the first call). */
let menuMark: string | null = null;

/** Puts the mark on the menu button when it exists. */
function applyMenuMark(): void {
    if (!menuButton) return;
    menuButton.classList.toggle("esp-hb-marked", !!menuMark);
    menuButton.title = menuMark ? menuMark : "Flash firmware, board and wireless upload";
}

/** Registers a header control. The button keeps its id; `visible` is asked on every layout pass. */
export function addHeaderButton(button: HTMLButtonElement, visible: () => boolean = () => true): void {
    if (!bar) buildBar();
    button.classList.add("esp-hb-item");
    button.type = "button";
    items.insertBefore(button, items.querySelector(".esp-hb-versionrow"));   // the version row stays last
    entries.push({ button, visible });
    scheduleLayout();
}

// ---- measuring ----------------------------------------------------------------------------------------------------

/** Returns the rectangles of the PXT header elements that really take space (width and height above zero). */
function headerObstacles(): DOMRect[] {
    // the editor has `.logo-button`; the home page has `.ui.item.logo` items (an empty organization item and the brand with the image);
    // in the editor the brand item wraps `.logo-button`, so it is left out there to keep the editor layout as it was
    const selector = "#mainmenu .left.menu .logo-button, #mainmenu .left.menu > .ui.item.logo:not(:has(.logo-button)), #mainmenu #editortoggle, #mainmenu .right.menu > *, " +
        "#mainmenu .center.menu > *:not(.editor-menuitem)";
    return Array.from(document.querySelectorAll<HTMLElement>(selector))
        .map(e => e.getBoundingClientRect())
        .filter(r => r.width > 0 && r.height > 0)
        .sort((a, b) => a.left - b.left);
}

/** Returns the free gaps of the header from left to right (each reduced by MARGIN on both sides). */
function findGaps(header: DOMRect): Gap[] {
    const gaps: Gap[] = [];
    let cursor = header.left;                                   // right end of everything seen so far
    for (const r of headerObstacles()) {
        const gap = { start: cursor + MARGIN, end: r.left - MARGIN };
        if (gap.end - gap.start >= MIN_GAP) gaps.push(gap);
        cursor = Math.max(cursor, r.right);
    }
    return gaps;
}

/** Natural width of the bar in its current mode. */
function barWidth(): number {
    bar.style.left = "0px";
    return bar.getBoundingClientRect().width;
}

/** Switches the bar between the row, the labelled menu button and the icon-only menu button. */
function setMode(mode: Mode): void {
    bar.classList.toggle("esp-hb-menu", mode !== "inline");
    menuButton.textContent = mode === "icon" ? "\u2630" : "Device \u25BE";   // trigram / small down arrow
    const role = mode === "inline" ? null : "menuitem";
    for (const e of entries) role ? e.button.setAttribute("role", role) : e.button.removeAttribute("role");
    if (mode === "inline") items.removeAttribute("role"); else items.setAttribute("role", "menu");
}

/** Chooses the mode and the gap for the buttons; returns the gap used and the bar width, or null when there is no button. */
function placeButtons(gaps: Gap[], reserve: number): { gap: Gap; width: number } | null {
    const used = tryModes(gaps, reserve);
    if (used && !bar.classList.contains("esp-hb-menu")) setMenuOpen(false, false);   // a row has no menu to keep open
    return used;
}

/** Tries row, labelled menu and icon menu in the first gap, then the icon menu in the other gaps (widest first). */
function tryModes(gaps: Gap[], reserve: number): { gap: Gap; width: number } | null {
    if (!entries.some(e => e.visible())) return null;
    const tries: [Mode, Gap, number][] = [["inline", gaps[0], reserve], ["menu", gaps[0], reserve], ["icon", gaps[0], reserve],
        ...gaps.slice(1).sort((a, b) => (b.end - b.start) - (a.end - a.start)).map(g => ["icon", g, 0] as [Mode, Gap, number])];
    for (const [mode, gap, spare] of tries) {
        if (!gap) continue;
        setMode(mode);
        const width = barWidth();
        if (width + spare <= gap.end - gap.start) return { gap, width };
    }
    // nothing is wide enough: keep the icon button in the widest gap (clipped by nothing, but tight)
    const widest = gaps.slice().sort((a, b) => (b.end - b.start) - (a.end - a.start))[0] || { start: MARGIN, end: MARGIN + 40 };
    setMode("icon");
    return { gap: widest, width: barWidth() };
}

/** Puts the version label into the last gap that has room for it (beside the buttons when they share the gap). */
function placeVersion(gaps: Gap[], used: { gap: Gap; width: number } | null, header: DOMRect): void {
    const width = versionButton.getBoundingClientRect().width;
    for (const gap of gaps.slice().reverse()) {
        const taken = used && used.gap === gap ? used.width + SPACING : 0;
        if (gap.end - gap.start - taken >= width) {
            versionButton.style.display = "";
            versionButton.style.left = (gap.end - width) + "px";
            versionButton.style.top = header.top + "px";
            versionButton.style.height = header.height + "px";
            return;
        }
    }
    versionButton.style.display = "none";                       // no room: the menu still shows the version row
    setInfoOpen(false);
}

/** Positions the opened menu / info box below the header, inside the window. */
function placePopups(header: DOMRect): void {
    const vw = document.documentElement.clientWidth;
    const below = header.bottom + 2;
    const menuLeft = Math.max(MARGIN, Math.min(parseFloat(bar.style.left) || 0, vw - items.offsetWidth - MARGIN));
    items.style.left = menuLeft + "px";
    items.style.top = below + "px";
    items.style.maxHeight = `calc(100vh - ${below + MARGIN}px)`;
    const infoLeft = Math.max(MARGIN, Math.min(versionButton.getBoundingClientRect().left, vw - versionInfo.offsetWidth - MARGIN));
    versionInfo.style.left = infoLeft + "px";
    versionInfo.style.top = below + "px";
}

/** Recomputes the whole layout. */
function layout(): void {
    pendingLayout = false;
    const header = document.querySelector<HTMLElement>("#mainmenu");
    if (!header) { bar.style.display = "none"; versionButton.style.display = "none"; return; }
    const hr = header.getBoundingClientRect();
    for (const e of entries) e.button.hidden = !e.visible();
    versionButton.style.display = "";
    versionButton.style.left = "0px";
    const vw = versionButton.getBoundingClientRect().width;
    const gaps = findGaps(hr);
    const otherHasVersion = gaps.slice(1).some(g => g.end - g.start >= vw);
    bar.style.display = "";
    bar.style.top = hr.top + "px";
    bar.style.height = hr.height + "px";
    const used = placeButtons(gaps, otherHasVersion ? 0 : vw + SPACING);
    if (used) bar.style.left = used.gap.start + "px"; else bar.style.display = "none";
    placeVersion(gaps, used, hr);
    placePopups(hr);
}

/** Runs layout() once before the next paint, however many triggers arrived. */
function scheduleLayout(): void {
    if (pendingLayout) return;
    pendingLayout = true;
    requestAnimationFrame(layout);
}

// ---- menu and version box -------------------------------------------------------------------------------------------

/** Visible menu entries in order. */
function menuItems(): HTMLButtonElement[] {
    return entries.filter(e => !e.button.hidden).map(e => e.button);
}

/** Opens or closes the menu; `focusFirst` moves the focus into it (keyboard users). */
function setMenuOpen(open: boolean, focusFirst: boolean): void {
    menuOpen = open;
    bar.classList.toggle("esp-hb-open", open);
    menuButton.setAttribute("aria-expanded", String(open));
    if (open) setInfoOpen(false);
    if (open && focusFirst) { scheduleLayout(); requestAnimationFrame(() => menuItems()[0]?.focus()); }
}

/** Opens or closes the small version info box. */
function setInfoOpen(open: boolean): void {
    infoOpen = open;
    versionInfo.style.display = open ? "block" : "none";
    versionButton.setAttribute("aria-expanded", String(open));
    if (open) { setMenuOpen(false, false); scheduleLayout(); }
}

/** Arrow / Home / End navigation inside the open menu. */
function onMenuKey(ev: KeyboardEvent): void {
    const list = menuItems();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const move = (i: number) => { ev.preventDefault(); list[(i + list.length) % list.length]?.focus(); };
    if (ev.key === "ArrowDown") move(at + 1);
    else if (ev.key === "ArrowUp") move(at - 1);
    else if (ev.key === "Home") move(0);
    else if (ev.key === "End") move(list.length - 1);
}

/** Hooks every event that can change the free space or must close a popup. */
function installEvents(): void {
    window.addEventListener("resize", scheduleLayout);
    window.addEventListener("orientationchange", scheduleLayout);
    window.visualViewport?.addEventListener("resize", scheduleLayout);
    document.fonts?.ready.then(scheduleLayout);
    // the home page logo gets its width from its image: lay out again when the image arrives (load does not bubble, so capture)
    document.addEventListener("load", ev => { if ((ev.target as Element).closest?.("#mainmenu")) scheduleLayout(); }, true);
    // project open / close, tab switches and label changes all touch the header's DOM
    const header = document.querySelector("#mainmenu");
    const watch = new MutationObserver(scheduleLayout);
    const observeHeader = () => {
        const h = document.querySelector("#mainmenu");
        if (h) watch.observe(h, { subtree: true, childList: true, attributes: true, characterData: true });
    };
    observeHeader();
    if (!header) new MutationObserver((_, o) => { if (document.querySelector("#mainmenu")) { observeHeader(); scheduleLayout(); o.disconnect(); } })
        .observe(document.body, { childList: true, subtree: true });
    setInterval(scheduleLayout, POLL_MS);                      // safety net (the board label changes without a header mutation)
    items.addEventListener("click", ev => { if ((ev.target as HTMLElement).closest(".esp-hb-item")) setMenuOpen(false, false); });
    items.addEventListener("keydown", onMenuKey);
    document.addEventListener("pointerdown", ev => {           // tap outside closes the popups
        const t = ev.target as Node;
        if (menuOpen && !bar.contains(t)) setMenuOpen(false, false);
        if (infoOpen && !versionInfo.contains(t) && !versionButton.contains(t)) setInfoOpen(false);
    }, true);
    document.addEventListener("keydown", ev => {
        if (ev.key !== "Escape") return;
        if (menuOpen) { setMenuOpen(false, false); menuButton.focus(); }
        if (infoOpen) { setInfoOpen(false); versionButton.focus(); }
    });
    bar.addEventListener("focusout", ev => {                   // Tab out of the menu closes it
        const next = ev.relatedTarget as Node | null;
        if (menuOpen && next && !bar.contains(next)) setMenuOpen(false, false);
    });
}
