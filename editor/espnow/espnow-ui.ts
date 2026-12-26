// espnow-ui.ts - the "Radio" dialog: access code profile, "Enable radio upload on this board" and "Set up this board
// as radio stick" (both written over USB). Plain DOM; element ids are used by the Playwright tests.

import { BOX_CSS, BTN_CSS, el, explainBleError, modal } from "../ble/ble-ui";
import { ProfileStore, codeStrength } from "../secure/profile";

/** What the dialog may ask of the editor (the USB sessions live in extension.ts). */
export interface RadioHost {
    profile: ProfileStore;
    /** Why the selected board cannot use ESP-NOW, or "" when it can. */
    boardProblem(): string;
    /** USB: installs the runtime and writes /espnow.json (key from the profile) with the board name; restarts the board. */
    enableOnBoard(name: string): Promise<void>;
    /** USB: removes /espnow.json. */
    disableOnBoard(): Promise<void>;
    /** USB: installs the runtime, writes /bridge.json, restarts: the board becomes a radio stick. */
    setupStick(): Promise<void>;
    /** Leaves the stick role (EXIT) and removes /bridge.json over USB. */
    disableStick(): Promise<void>;
    connectionPref(): string | null;
    setConnectionPref(id: string | null): void;
}

let open = false;

/** Opens the dialog. */
export function openRadioDialog(host: RadioHost): void {
    if (open) return;
    open = true;
    const code = el("p", "font:bold 18px monospace;letter-spacing:2px;background:#eef7f6;padding:6px;word-break:break-all", { id: "esp-radio-code" });
    const strength = el("p", "margin:0;color:#7a4a00", { id: "esp-radio-strength" });
    const status = el("p", "font-weight:bold", { id: "esp-radio-status" });
    const error = el("p", "color:#a40000;white-space:pre-wrap", { id: "esp-radio-error" });
    const gen = el("button", BTN_CSS, { id: "esp-radio-generate", textContent: "New access code" });
    const own = el("input", "width:11em", { id: "esp-radio-own", type: "text", placeholder: "own passphrase (8+)" });
    const ownSet = el("button", BTN_CSS, { id: "esp-radio-own-set", textContent: "Use it" });
    const pairing = el("input", "width:100%", { id: "esp-radio-pairing", type: "text", placeholder: "pairing string espb1:..." });
    const imp = el("button", BTN_CSS, { id: "esp-radio-import", textContent: "Import pairing string" });
    const exp = el("button", BTN_CSS + ";background:#777", { id: "esp-radio-export", textContent: "Show pairing string" });
    const name = el("input", "width:9em", { id: "esp-radio-name", type: "text", placeholder: "board name", value: "Board 1" });
    const enable = el("button", BTN_CSS, { id: "esp-radio-enable", textContent: "Enable radio upload on this board (USB)" });
    const disable = el("button", BTN_CSS + ";background:#a05a00", { id: "esp-radio-disable", textContent: "Disable (USB)" });
    const stick = el("button", BTN_CSS + ";background:#6a3d9a", { id: "esp-radio-stick", textContent: "Set up this board as radio stick (USB)" });
    const stickOff = el("button", BTN_CSS + ";background:#a05a00", { id: "esp-radio-stick-off", textContent: "Disable stick (USB)" });
    const use = el("button", BTN_CSS, { id: "esp-radio-use", textContent: "Download over radio" });
    const close = el("button", BTN_CSS + ";background:#777", { id: "esp-radio-close", textContent: "Close" });
    const problem = host.boardProblem();
    if (problem) enable.disabled = true;
    const refresh = () => {
        const p = host.profile.get();
        code.textContent = p ? p.code : "(no access code yet)";
        const s = p ? codeStrength(p.code) : null;
        strength.textContent = s === "weak" ? "This passphrase is weak: anyone who guesses it can upload to your boards. A generated code is better." : "";
        use.disabled = !p;
    };
    refresh();
    const busy = async (fn: () => Promise<void>, doing: string, done: string) => {
        error.textContent = "";
        status.textContent = doing;
        [enable, disable, stick, stickOff].forEach(b => b.disabled = true);
        try { await fn(); status.textContent = done; } catch (e) { error.textContent = explainBleError(e); status.textContent = ""; }
        finally { [disable, stick, stickOff].forEach(b => b.disabled = false); enable.disabled = !!problem; }
    };
    const guard = (fn: () => void) => { try { error.textContent = ""; fn(); refresh(); } catch (e) { error.textContent = (e as Error).message; } };
    gen.addEventListener("click", () => guard(() => { host.profile.generate(); status.textContent = "New access code. Boards that use the old one must be enabled again."; }));
    ownSet.addEventListener("click", () => guard(() => { host.profile.setPassphrase(own.value); status.textContent = "Passphrase saved."; }));
    imp.addEventListener("click", () => guard(() => { host.profile.importPairing(pairing.value); status.textContent = "Pairing string imported."; }));
    exp.addEventListener("click", () => guard(() => { pairing.value = host.profile.exportPairing() || ""; status.textContent = "Copy this string into the Radio dialog of your other browser."; }));
    enable.addEventListener("click", () => void busy(async () => {
        if (!host.profile.get()) host.profile.generate();
        refresh();
        await host.enableOnBoard(name.value.trim() || "Board");
        host.setConnectionPref("espnow");
    }, "Installing the runtime and enabling radio upload over USB ...", "Enabled. The board restarts; then use Download (a radio stick is needed once: set one up below)."));
    disable.addEventListener("click", () => void busy(() => host.disableOnBoard(), "Disabling over USB ...", "Radio upload is off on this board again."));
    stick.addEventListener("click", () => void busy(() => host.setupStick(), "Making this board a radio stick over USB ...",
        "This board is now a radio stick (it relays between USB and the radio and no longer runs programs). Plug it into the computer you edit on."));
    stickOff.addEventListener("click", () => void busy(() => host.disableStick(), "Leaving the stick role ...", "This board runs programs again."));
    use.addEventListener("click", () => { host.setConnectionPref("espnow"); status.textContent = "Download uses the radio."; });
    const info = el("p", "", {}, "Upload wirelessly over ESP-NOW through a radio stick (a spare board on USB). One access code pairs all your boards; " +
        "the link is encrypted. Both the board and the stick are set up over a USB cable once. See docs/espnow-upload.md.");
    const box = el("div", BOX_CSS + ";max-height:90vh;overflow:auto", {}, el("h3", "margin:0 0 8px", { textContent: "Radio upload (ESP-NOW)" }), info,
        el("b", "", { textContent: "Access code" }), code, strength,
        el("div", "display:flex;gap:6px;flex-wrap:wrap;margin:4px 0", {}, gen, own, ownSet),
        el("div", "display:flex;gap:6px;flex-wrap:wrap;margin:4px 0", {}, pairing, imp, exp),
        el("b", "", { textContent: "This board (USB)" }), el("p", "color:#7a4a00", { id: "esp-radio-problem", textContent: problem }),
        el("div", "display:flex;gap:6px;flex-wrap:wrap;margin:4px 0", {}, name, enable, disable),
        el("b", "", { textContent: "Radio stick (USB)" }),
        el("div", "display:flex;gap:6px;flex-wrap:wrap;margin:4px 0", {}, stick, stickOff),
        status, error, el("div", "display:flex;gap:6px", {}, use, close));
    const remove = modal("esp-radio", box);
    close.addEventListener("click", () => { remove(); open = false; });
}
