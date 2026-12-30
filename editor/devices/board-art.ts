// board-art.ts - the picture of a board in the device list (task 233).
//
// The photos are the studio's own board pictures (docs/static/boards/<id>.jpg, task 218), the same files "Choose your hardware"
// shows. A board of unknown type (or a picture that fails to load) gets a neutral drawn placeholder, never a broken image.

import { boardIdOfTitle } from "./transport-state";

/** Address of the photo of a board id, relative to the page the editor runs on (works below any route prefix). */
export function boardImageUrl(id: string, pageUrl: string): string {
    return new URL(`docs/static/boards/${id}.jpg`, pageUrl).toString();
}

/** The neutral placeholder: a small circuit-board outline (inline SVG, no file to load). */
export function placeholder(): SVGElement {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 64 40");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Board type unknown");
    svg.style.cssText = "width:100%;height:100%;color:#9aa8a8";
    svg.innerHTML = '<rect x="4" y="4" width="56" height="32" rx="4" fill="none" stroke="currentColor" stroke-width="2"/>' +
        '<rect x="24" y="14" width="16" height="12" fill="currentColor"/>' +
        '<path d="M10 12h10M10 20h10M10 28h10M44 12h10M44 20h10M44 28h10" stroke="currentColor" stroke-width="2"/>';
    return svg;
}

/**
 * A box showing the photo of the board of this title (alt text = the title). `size` is the CSS width of the box, the height
 * follows the 4:3 ratio of the photos; the picture is `contain`ed so it always shows completely.
 */
export function boardPhoto(title: string | undefined, size: string, pageUrl: string = location.href): HTMLElement {
    const box = document.createElement("span");
    box.className = "esp-board-photo";
    box.style.cssText = `display:inline-block;flex:none;width:${size};aspect-ratio:4/3;background:#f1f4f4;border-radius:6px;overflow:hidden`;
    const id = boardIdOfTitle(title);
    if (!id) { box.append(placeholder()); return box; }
    const img = document.createElement("img");
    img.alt = title || "";
    img.loading = "lazy";
    img.src = boardImageUrl(id, pageUrl);
    img.style.cssText = "width:100%;height:100%;object-fit:contain;display:block";
    img.addEventListener("error", () => { img.remove(); box.append(placeholder()); });   // a missing file never shows a broken image
    box.append(img);
    return box;
}
