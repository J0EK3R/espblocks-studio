// card-dialog.ts - the small modal dialogs of the project cards (delete confirmation, rename, error, busy overlay).
//
// They are plain DOM (no React) and independent of PXT's own dialogs: a dimmed backdrop, a box with a title, a body and
// a row of buttons. Behaviour shared by all of them:
//   - the initially focused element is chosen by the caller (Cancel for the delete question, the text field for rename),
//   - Escape, the close button and a tap on the backdrop cancel,
//   - Tab stays inside the box, the focus returns to the element that had it before,
//   - all texts are set with textContent, so a project name is never interpreted as HTML.

/** One button of a dialog. */
export interface DialogButton {
    label: string;
    /** "danger" = red, "primary" = filled, "plain" = outlined. */
    kind: "danger" | "primary" | "plain";
    /** Value the dialog resolves with when the button is pressed. */
    result: string;
    /** Focus this button when the dialog opens. */
    initialFocus?: boolean;
    /** Disabled while false (checked on every `refresh`). */
    enabled?: () => boolean;
    /** Label that follows the dialog state (set again on every `refresh`); `label` is the first text. */
    text?: () => string;
}

/** What a caller passes to openDialog. */
export interface DialogSpec {
    id: string;
    title: string;
    /** Body content, built by the caller (text only, through textContent). */
    body: HTMLElement[];
    buttons: DialogButton[];
    /** "alertdialog" for errors. */
    role?: "dialog" | "alertdialog";
    /** Put the box at the top of the window (rename: stays visible above the on-screen keyboard). */
    top?: boolean;
    /** Element inside the body that should get the initial focus instead of a button. */
    focusElement?: HTMLElement;
    /** Called for Enter pressed inside a text field; returns the button result to use, or null to ignore. */
    onEnter?: () => string | null;
    /** A wider box (560 px) for dialogs with lists. */
    wide?: boolean;
}

/** Handle returned to the caller: lets it re-evaluate which buttons are enabled while the user types. */
export interface DialogHandle {
    result: Promise<string>;
    refresh(): void;
    close(result: string): void;
}

let styleAdded = false;

/** Adds the style sheet of the dialogs (once). */
function addStyle(): void {
    if (styleAdded) return;
    styleAdded = true;
    const css = `
.esp-dlg-backdrop{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;
 overflow:auto;padding:16px;box-sizing:border-box}
.esp-dlg-backdrop.esp-dlg-top{align-items:flex-start;padding-top:12px}
.esp-dlg{position:relative;margin:auto;background:#fff;color:#1b2a2a;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.45);box-sizing:border-box;
 width:420px;max-width:100%;padding:18px 20px 16px;font:15px/1.45 sans-serif}
.esp-dlg-top .esp-dlg{margin:0 auto}
.esp-dlg{display:flex;flex-direction:column;max-height:calc(100vh - 32px)}
.esp-dlg.esp-wide{width:560px}
.esp-dlg-body{overflow-y:auto;min-height:0;flex:1 1 auto}
.esp-dlg h2{margin:0 36px 10px 0;font:bold 18px/1.3 sans-serif;color:inherit;overflow-wrap:anywhere}
.esp-dlg p{margin:0 0 8px;overflow-wrap:anywhere}
.esp-dlg-close{position:absolute;top:6px;right:6px;width:40px;height:40px;border:0;border-radius:8px;background:transparent;color:inherit;font-size:24px;line-height:1;cursor:pointer}
.esp-dlg-actions{display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end;margin-top:14px}
.esp-dlg-btn{min-width:96px;min-height:44px;padding:8px 16px;border-radius:8px;font:bold 15px sans-serif;cursor:pointer;border:2px solid #455a64;background:#fff;color:#1b2a2a}
.esp-dlg-btn.esp-danger{background:#c62828;border-color:#c62828;color:#fff}
.esp-dlg-btn.esp-primary{background:#00796b;border-color:#00796b;color:#fff}
.esp-dlg-btn:disabled{opacity:.45;cursor:not-allowed}
.esp-dlg input[type=text],.esp-dlg input[type=password]{width:100%;box-sizing:border-box;min-height:44px;padding:8px 10px;font:16px sans-serif;border:2px solid #455a64;border-radius:8px;background:#fff;color:#1b2a2a}
.esp-dlg .esp-dlg-hint{color:#b71c1c;min-height:1.4em;font-size:13px}
.esp-dlg button:focus-visible,.esp-dlg input:focus-visible,.esp-card-actions button:focus-visible{outline:3px solid #ffb300;outline-offset:2px}
body.high-contrast .esp-dlg{background:#000;color:#fff;border:2px solid #fff}
body.high-contrast .esp-dlg-btn,body.high-contrast .esp-dlg input[type=text],body.high-contrast .esp-dlg input[type=password]{background:#000;color:#fff;border-color:#fff}
body.high-contrast .esp-dlg-btn.esp-danger{background:#ff5252;border-color:#fff;color:#000}
body.high-contrast .esp-dlg-btn.esp-primary{background:#ffeb3b;border-color:#fff;color:#000}
body.high-contrast .esp-dlg .esp-dlg-hint{color:#ff8a80}
/* a choice list (radio buttons with a description), used by the delete questions */
.esp-dlg-choices{border:0;margin:6px 0 0;padding:0;min-width:0}
.esp-dlg-choice{display:flex;align-items:flex-start;gap:10px;min-height:44px;margin:6px 0;padding:6px 8px;border:2px solid #b0bec5;border-radius:8px;cursor:pointer}
.esp-dlg-choice:has(input:checked){border-color:#455a64;background:#eceff1}
.esp-dlg-choice input{flex:none;width:22px;height:22px;margin:2px 0 0}
.esp-dlg-choice .esp-dlg-choice-title{display:block;font-weight:bold}
.esp-dlg-choice .esp-dlg-choice-text{display:block;font-size:13px;line-height:1.4;color:#37474f;overflow-wrap:anywhere}
.esp-dlg-choice .esp-dlg-choice-warn{display:block;margin-top:4px;font-size:13px;line-height:1.4;color:#8a3b00;font-weight:bold;overflow-wrap:anywhere}
.esp-dlg-note{font-size:13px;color:#37474f}
body.high-contrast .esp-dlg-choice{border-color:#fff}
body.high-contrast .esp-dlg-choice:has(input:checked){background:#1a1a1a;border-color:#ffeb3b}
body.high-contrast .esp-dlg-choice .esp-dlg-choice-text,body.high-contrast .esp-dlg-note{color:#e0e0e0}
body.high-contrast .esp-dlg-choice .esp-dlg-choice-warn{color:#ffeb3b}
.esp-dlg-choice input:focus-visible{outline:3px solid #ffb300;outline-offset:2px}
.esp-busy-note{background:#fff;color:#1b2a2a;border-radius:10px;padding:16px 22px;font:bold 16px sans-serif;margin:auto}
body.high-contrast .esp-busy-note{background:#000;color:#fff;border:2px solid #fff}`;
    const style = document.createElement("style");
    style.id = "esp-dialog-style";
    style.textContent = css;
    document.head.appendChild(style);
}

/** Creates an element with a class and optional text. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text) e.textContent = text;
    return e;
}

/** Returns the focusable, enabled elements of the dialog in tab order. */
function focusables(box: HTMLElement): HTMLElement[] {
    return Array.from(box.querySelectorAll<HTMLElement>("button,input")).filter(e => !(e as HTMLButtonElement).disabled && e.getClientRects().length > 0);
}

/** Opens a dialog; its `result` resolves with the pressed button's result, or "cancel" for Escape / close / backdrop. */
export function openDialog(spec: DialogSpec): DialogHandle {
    addStyle();
    const previous = document.activeElement as HTMLElement | null;
    const backdrop = el("div", "esp-dlg-backdrop" + (spec.top ? " esp-dlg-top" : ""));
    backdrop.id = spec.id + "-backdrop";
    const box = el("div", "esp-dlg");
    box.id = spec.id;
    if (spec.wide) box.classList.add("esp-wide");
    box.setAttribute("role", spec.role || "dialog");
    box.setAttribute("aria-modal", "true");
    const heading = el("h2", "", spec.title);
    heading.id = spec.id + "-title";
    box.setAttribute("aria-labelledby", heading.id);
    const closeButton = el("button", "esp-dlg-close", "\u00d7");
    closeButton.type = "button";
    closeButton.setAttribute("aria-label", "Close");
    const actions = el("div", "esp-dlg-actions");
    const buttons = spec.buttons.map(b => {
        const node = el("button", `esp-dlg-btn esp-${b.kind}`, b.label);
        node.type = "button";
        node.dataset.result = b.result;
        actions.appendChild(node);
        return { spec: b, node };
    });
    const body = el("div", "esp-dlg-body");                      // scrolls when the window is short (tablet 475 px), buttons stay visible
    body.append(...spec.body);
    box.append(closeButton, heading, body, actions);
    backdrop.appendChild(box);
    document.body.appendChild(backdrop);

    let settle: (r: string) => void = () => { };
    const result = new Promise<string>(res => { settle = res; });
    let closed = false;
    const close = (r: string): void => {
        if (closed) return;
        closed = true;
        backdrop.remove();
        document.removeEventListener("keydown", onKey, true);
        if (previous && document.contains(previous)) previous.focus();
        settle(r);
    };
    const refresh = (): void => buttons.forEach(b => {
        b.node.disabled = b.spec.enabled ? !b.spec.enabled() : false;
        if (b.spec.text) b.node.textContent = b.spec.text();
    });
    const onKey = (ev: KeyboardEvent): void => {
        if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); close("cancel"); return; }
        if (ev.key === "Enter" && spec.onEnter && (ev.target as HTMLElement).tagName === "INPUT") {
            const r = spec.onEnter();
            ev.preventDefault();
            if (r !== null) close(r);
            return;
        }
        if (ev.key !== "Tab") return;
        const list = focusables(box);
        if (!list.length) return;
        const first = list[0], last = list[list.length - 1];
        const active = document.activeElement;
        if (!box.contains(active)) { ev.preventDefault(); first.focus(); }
        else if (ev.shiftKey && active === first) { ev.preventDefault(); last.focus(); }
        else if (!ev.shiftKey && active === last) { ev.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey, true);
    closeButton.addEventListener("click", () => close("cancel"));
    // a tap on the dimmed area (not inside the box) cancels
    backdrop.addEventListener("click", ev => { if (ev.target === backdrop) close("cancel"); });
    buttons.forEach(b => b.node.addEventListener("click", () => { if (!b.node.disabled) close(b.spec.result); }));
    refresh();
    const initial = spec.focusElement || buttons.find(b => b.spec.initialFocus)?.node || buttons[0].node;
    initial.focus();
    if (initial instanceof HTMLInputElement) initial.select();
    return { result, refresh, close };
}

/** Shows a full-window "please wait" layer (hides the editor that flashes up while PXT's own path runs). Returns its remover. */
export function showBusy(text: string): () => void {
    addStyle();
    const backdrop = el("div", "esp-dlg-backdrop");
    backdrop.id = "esp-busy";
    const note = el("div", "esp-busy-note", text);
    note.setAttribute("role", "status");
    backdrop.appendChild(note);
    document.body.appendChild(backdrop);
    return () => backdrop.remove();
}
