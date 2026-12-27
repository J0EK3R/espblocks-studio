// board-button.ts - the "Board: <name>" button in the page header.
//
// PXT has a hardware chooser dialog (cards of the hw--- packages) but this target's menus do not offer
// it on the desktop layout, so the button opens it directly. The label follows the active board and the
// button is only shown while a project is open in the editor.

import { addHeaderButton } from "./header-bar";

/** The part of the PXT project view the button needs. */
export interface ChooseHwHost {
    showChooseHwDialog(skipDownload?: boolean): void;
}

/** Returns the readable name of the active board ("iot:bit", ...) from the card of its hw--- package. */
export function activeBoardName(): string {
    const id = pxt.hwVariant;
    const cfg = pxt.getHwVariants().find(c => c.name === "hw---" + id);
    const card = cfg && cfg.card && cfg.card.name;
    return card ? card.replace(/^Board for /, "") : id || "?";
}

/** Adds the button to the header bar and keeps its label current; the bar shows it only inside an open project. */
export function installBoardButton(host: ChooseHwHost): HTMLButtonElement {
    const b = document.createElement("button");
    b.id = "esp-board-button";
    b.title = "Choose the board: pin map, simulator and blocks follow it";
    b.style.background = "#2a4d8f";
    // skipDownload = true: choosing a board must not start a (cloud) compile like the stock hardware dialog
    b.addEventListener("click", () => host.showChooseHwDialog(true));
    const refresh = () => { b.textContent = "Board: " + activeBoardName(); };
    refresh();
    setInterval(refresh, 700);
    addHeaderButton(b, () => !!document.querySelector("#editortools"));   // only inside an open project
    return b;
}
