// board-cards.ts - working links on PXT cards: a "Details" link on the board cards of "Choose your hardware" and a corrected
// "Learn More" link on the bundled extension cards of the Extensions dialog.
//
// Why own DOM decoration: PXT renders both dialogs with React and builds the links itself. The board cards' own `learnMoreUrl` sits in
// a block that Semantic UI hides below 768 px (`mobile hide`), and the extension cards get `/reference/<name>`, a page the studio does
// not have (it is hosted below /espblocks-studio/ and ends at a 404). A MutationObserver (same pattern as project-cards.ts) therefore
//   - appends `a.esp-board-details` ("Details", opens docs/boards/<id>.md on GitHub) to every board card, and
//   - rewrites the href of `a.link-button` of a bundled extension card to docs/extensions/<name>.md on GitHub, and the href of the
//     dialog's help button (`/extensions`) to docs/extensions.md, and the footer link of "Choose your hardware" (`/hardware`) to
//     docs/boards/README.md.
// Both anchors are real links (mouse, touch and keyboard work natively). The events are stopped in the capture phase on the anchor so
// that PXT's card handler (select the board / add the extension) never sees them; the default action (open the page) stays.
// Nothing in node_modules is changed; a re-render of PXT creates new DOM, the next observer pass decorates it again.

import { el } from "./card-dialog";

/** Where the Markdown pages live: the public repository of the studio, branch main. */
export const DOCS_BASE = "https://github.com/J0EK3R/espblocks-studio/blob/main/docs/";

/** Bundled extensions that have a page docs/extensions/<name>.md (a drift test compares this list with libs/ and docs/extensions/). */
export const EXTENSION_PAGES = ["iot", "led", "neopixel", "oled", "pins", "radio", "superbit"];

/** The hardware variants PXT knows: `name` is "hw---<id>", `card.name` the card title ("Board for iot:bit"). */
interface VariantLike {
    name: string;
    card?: { name?: string };
}

/** Page of a board (docs/boards/<id>.md); the ids are the names of the hw--- packages without the prefix. */
export function boardDetailsUrl(id: string): string {
    return `${DOCS_BASE}boards/${id}.md`;
}

/** Page of a bundled extension; an extension without its own page gets the overview page. */
export function extensionUrl(name: string): string {
    return EXTENSION_PAGES.includes(name) ? `${DOCS_BASE}extensions/${name}.md` : `${DOCS_BASE}extensions.md`;
}

/** The name PXT put into a bundled extension's "Learn More" href (`/reference/<name>`), or null for any other link. */
export function bundledNameOf(href: string | null): string | null {
    const m = /^\/reference\/([A-Za-z0-9_-]+)$/.exec(href || "");
    return m ? m[1] : null;
}

/** The board id of a board card (looked up by its title in the variants list), or null when the title is not a known board. */
export function boardIdOfCard(card: Element, variants: VariantLike[]): string | null {
    const title = (card.querySelector(".header")?.textContent || "").trim();
    const hit = variants.find(v => v.card && v.card.name === title);
    return hit ? hit.name.replace(/^hw---/, "") : null;
}

/** Adds the style sheet of the two link kinds (once). */
function injectStyle(): void {
    if (document.getElementById("esp-board-cards-style")) return;
    const css = `
/* the row sits at the bottom of the card, below the text; it never covers the picture */
.esp-board-details-row{display:flex;justify-content:flex-end;padding:0 8px 8px;box-sizing:border-box}
.esp-board-details{display:inline-flex;align-items:center;justify-content:center;min-width:44px;min-height:44px;padding:0 14px;box-sizing:border-box;
 border:1px solid #2a4d8f;border-radius:8px;background:#fff;color:#2a4d8f!important;font-weight:600;text-decoration:none!important;cursor:pointer}
.esp-board-details:hover{background:#e8eefb}
.esp-board-details:focus-visible,.common-extension-card a.link-button:focus-visible{outline:3px solid #ff9800;outline-offset:2px}
body.high-contrast .esp-board-details{background:#000;color:#fff!important;border:2px solid #fff}
body.high-contrast .esp-board-details:hover{background:#222}`;
    const style = document.createElement("style");
    style.id = "esp-board-cards-style";
    style.textContent = css;
    document.head.appendChild(style);
}

/** Stops the events of an anchor from reaching PXT's card handler (select the board / add the extension); opening the link is kept. */
function shield(a: HTMLAnchorElement): void {
    for (const type of ["click", "keydown", "keyup", "pointerdown", "mousedown", "mouseup", "touchstart"]) {
        a.addEventListener(type, e => e.stopPropagation(), true);   // capture phase on the anchor: before React's document listener
    }
}

/** Adds, or keeps, the "Details" link of one board card. */
function decorateBoardCard(card: HTMLElement, variants: VariantLike[]): void {
    const id = boardIdOfCard(card, variants);
    const row = card.querySelector<HTMLElement>(":scope > .esp-board-details-row");
    if (!id) { row?.remove(); return; }
    const url = boardDetailsUrl(id);
    if (row && row.querySelector<HTMLAnchorElement>("a")?.href === url) return;     // already right
    row?.remove();
    const title = (card.querySelector(".header")?.textContent || id).trim();
    const a = el("a", "esp-board-details", "Details");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.setAttribute("aria-label", `Details for ${title}`);
    shield(a);
    const fresh = el("div", "esp-board-details-row");
    fresh.append(a);
    card.append(fresh);
}

/** Points the "Learn More" link of one bundled extension card at the page on GitHub. */
function decorateExtensionLink(a: HTMLAnchorElement): void {
    const name = bundledNameOf(a.getAttribute("href"));
    if (!name) return;                                   // already corrected, or a link of a non-bundled extension
    a.setAttribute("href", extensionUrl(name));
    a.setAttribute("rel", "noopener noreferrer");
    a.setAttribute("data-esp-fixed", name);
    shield(a);
}

/** Page of the Extensions dialog's help button (PXT links `/extensions`, which the studio does not have). */
export function extensionsHelpUrl(): string {
    return `${DOCS_BASE}extensions.md`;
}

/** Page behind the footer of "Choose your hardware" ("No hardware? Or want to add some? Learn more!"; PXT links `/hardware`). */
export function hardwareHelpUrl(): string {
    return `${DOCS_BASE}boards/README.md`;
}

/** Points the help links of the Extensions dialog and of "Choose your hardware" at the overview pages on GitHub. */
function decorateHelpLink(a: HTMLAnchorElement): void {
    a.setAttribute("href", a.getAttribute("href") === "/hardware" ? hardwareHelpUrl() : extensionsHelpUrl());
    a.setAttribute("rel", "noopener noreferrer");
    shield(a);
}

/** One pass over the DOM (idempotent). */
function sync(variants: () => VariantLike[]): void {
    document.querySelectorAll<HTMLElement>(".hardwaredialog .ui.card").forEach(c => decorateBoardCard(c, variants()));
    document.querySelectorAll<HTMLAnchorElement>(".common-extension-card a.link-button").forEach(decorateExtensionLink);
    document.querySelectorAll<HTMLAnchorElement>('a.common-button[href="/extensions"], .hardwaredialog a[href="/hardware"]').forEach(decorateHelpLink);
}

/** Starts the watcher. `variants` returns PXT's hardware variants (default: `pxt.getHwVariants()`). */
export function installBoardCards(variants: () => VariantLike[] = () => pxt.getHwVariants() as VariantLike[]): void {
    injectStyle();
    let pending = false;
    const run = () => { pending = false; try { sync(variants); } catch { /* a PXT change must never break the dialogs */ } };
    // several DOM changes of one render collapse into one pass in the next animation frame
    new MutationObserver(() => { if (!pending) { pending = true; requestAnimationFrame(run); } }).observe(document.body, { childList: true, subtree: true });
    run();
}
