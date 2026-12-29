// repo-ui.ts - the Repository dialog (list of the repository's projects) and the questions the service asks:
// password warning, conflict, removed folder, update. Plain DOM on top of card-dialog.ts; every text from outside (project
// names, repository names, GitHub messages) is set with textContent only.

import { DialogButton, el, openDialog, showBusy } from "../card-dialog";
import { cleanName } from "./layout";
import { Prompts } from "./service";
import { SecretHit, describeHits } from "./secrets";
import { SyncState, stateText } from "./state";
import { addGitStyle, boardTitle, clock, para, showStoreError } from "./ui-common";

/** What the Repository dialog needs from the controller. */
export interface RepoDialogHost {
    repoName(): string;
    isPrivate(): boolean;
    branch(): string;
    /** Rows of the dialog (already sorted); reads the last listing. */
    rows(): Promise<RepoRow[]>;
    checkedAt(): number;
    /** Reads the repository again. */
    refresh(): Promise<void>;
    /** Disconnects (the caller asks for confirmation first). */
    disconnect(): Promise<void>;
    /** The check mark "show the repository's projects on the home page". */
    showCards(): boolean;
    setShowCards(on: boolean): void;
}

/** One row of the list. */
export interface RepoRow {
    name: string;
    sub: string;
    buttons: { label: string; plain?: boolean; run: () => Promise<boolean> }[];
}

/** Strong text inside a paragraph. */
function strongPara(before: string, strong: string, after: string): HTMLParagraphElement {
    const p = el("p");
    p.append(before, el("strong", "", strong), after);
    return p;
}

/** Opens the Repository dialog. Resolves when it is closed. */
export async function openRepositoryDialog(host: RepoDialogHost): Promise<void> {
    addGitStyle();
    const head = el("div", "esp-gs-head");
    const info = el("div", "esp-gs-sub");
    info.id = "esp-gs-info";
    const tools = el("div");
    const refresh = el("button", "esp-gs-small", "Refresh");
    const disconnect = el("button", "esp-gs-small", "Disconnect");
    refresh.type = disconnect.type = "button";
    tools.append(refresh, " ", disconnect);
    head.append(info, tools);
    // the check mark that switches the group of repository cards on the home page on and off (applies at once)
    const showBox = el("input");
    showBox.type = "checkbox";
    showBox.id = "esp-gs-showcards";
    showBox.checked = host.showCards();
    showBox.addEventListener("change", () => host.setShowCards(showBox.checked));
    const showLabel = el("label", "esp-gs-label");
    showLabel.htmlFor = showBox.id;
    showLabel.append(showBox, el("span", "", "Show the repository's projects on the home page"));
    const list = el("ul", "esp-gs-list");
    list.setAttribute("aria-live", "polite");
    let handle: ReturnType<typeof openDialog> | null = null;

    /** Runs a job behind the busy layer; failures become an error box. Returns true when the job worked. */
    const busy = async (text: string, job: () => Promise<unknown>): Promise<boolean> => {
        const hide = showBusy(text);
        try { await job(); hide(); return true; }
        catch (e) { hide(); await showStoreError("The repository could not be used", e); return false; }
    };
    const render = async (): Promise<void> => {
        info.textContent = `${host.repoName()} (${host.isPrivate() ? "private" : "PUBLIC"}), branch ${host.branch()}, checked ${clock(host.checkedAt())}`;
        const rows = await host.rows();
        list.textContent = "";
        if (!rows.length) list.appendChild(el("li", "esp-gs-sub", "Nothing stored yet. Use the cloud button on a project card."));
        for (const r of rows) {
            const li = el("li", "esp-gs-row");
            const text = el("div");
            text.append(el("div", "esp-gs-name", r.name), el("div", "esp-gs-sub", r.sub));
            const btns = el("div", "esp-gs-rowbtns");
            for (const b of r.buttons) {
                const node = el("button", b.plain ? "esp-gs-plain" : "", b.label);
                node.type = "button";
                node.setAttribute("aria-label", `${b.label} ${r.name}`);
                node.addEventListener("click", async () => {
                    const keepOpen = await b.run();
                    if (keepOpen) await render(); else handle?.close("done");
                });
                btns.appendChild(node);
            }
            li.append(text, btns);
            list.appendChild(li);
        }
    };
    refresh.addEventListener("click", async () => { if (await busy("Reading the repository\u2026", () => host.refresh())) await render(); });
    disconnect.addEventListener("click", async () => {
        const ok = await openDialog({
            id: "esp-gs-disconnect", title: "Disconnect from the repository?",
            body: [para("The token and the connection are removed from this browser. Your projects here and the projects in the repository stay as they are."), para("You can connect again at any time.")],
            buttons: [{ label: "Cancel", kind: "plain", result: "cancel", initialFocus: true }, { label: "Disconnect", kind: "danger", result: "yes" }]
        }).result;
        if (ok === "yes") { await host.disconnect(); handle?.close("done"); }
    });
    await render();
    handle = openDialog({ id: "esp-gs-repo", title: "Repository", body: [head, showLabel, list], wide: true, buttons: [{ label: "Close", kind: "primary", result: "close", initialFocus: true }] });
    await handle.result;
}

/** The questions of the service as dialogs. */
export const dialogPrompts: Prompts = {
    async confirmSecrets(name: string, hits: SecretHit[]): Promise<{ go: boolean; skipAsk: boolean }> {
        addGitStyle();
        const box = el("input");
        box.type = "checkbox";
        box.id = "esp-gs-skip";
        const label = el("label", "esp-gs-label");
        label.htmlFor = box.id;
        label.append(box, el("span", "", "Do not ask again for this project"));
        const warn = el("div", "esp-gs-warn", "A private repository is not public, but everyone with access to it (and GitHub itself) can read this, and it stays in the history forever.");
        const r = await openDialog({
            id: "esp-gs-secrets", title: "This project may contain a password", role: "alertdialog",
            body: [strongPara("", cleanName(name), ` looks like it contains a WiFi or other password: ${describeHits(hits)}.`), warn, label],
            buttons: [{ label: "Cancel", kind: "plain", result: "cancel", initialFocus: true }, { label: "Upload anyway", kind: "danger", result: "go" }]
        }).result;
        return { go: r === "go", skipAsk: box.checked };
    },

    async chooseConflict(name: string, onlyRemote: string[]): Promise<"both" | "local" | "remote" | "cancel"> {
        addGitStyle();
        const n = cleanName(name);
        const body = [
            strongPara("", n, " was changed on this device and in the repository. Nothing has been overwritten. Choose what happens:"),
            strongPara("", "Keep both", `: your version is uploaded; the repository version is kept here as a copy named \u201c${n} (repository)\u201d.`),
            strongPara("", "Use mine", ": your version is uploaded; the repository version stays in the git history."),
            strongPara("", "Use the repository's", `: your version is kept here as \u201c${n} (before update)\u201d, then this project is replaced.`)
        ];
        body.slice(1).forEach(p => p.classList.add("esp-gs-choice"));
        if (onlyRemote.length) {
            // files someone else added to the project's folder: uploading this device's version removes them from the folder
            const shown = onlyRemote.slice(0, 5).map(f => f.slice(0, 60)).join(", ") + (onlyRemote.length > 5 ? `, and ${onlyRemote.length - 5} more` : "");
            body.push(el("div", "esp-gs-warn", `The repository folder also holds files this device does not have: ${shown}. "Keep both" and "Use mine" remove them from the folder (they stay in the git history); "Use the repository's" keeps them.`));
        }
        const buttons: DialogButton[] = [
            { label: "Cancel", kind: "plain", result: "cancel" },
            { label: "Use the repository's", kind: "plain", result: "remote" },
            { label: "Use mine", kind: "plain", result: "local" },
            { label: "Keep both", kind: "primary", result: "both", initialFocus: true }
        ];
        const r = await openDialog({ id: "esp-gs-conflict", title: "Changed in two places", body, buttons, wide: true }).result;
        return r === "both" || r === "local" || r === "remote" ? r : "cancel";
    },

    async chooseRemoved(name: string): Promise<"again" | "forget" | "cancel"> {
        addGitStyle();
        const r = await openDialog({
            id: "esp-gs-removed", title: "Removed from the repository",
            body: [strongPara("", cleanName(name), " is not in the repository any more (someone removed it there). It is still on this device."),
                strongPara("", "Store again", ": uploads this version as a new commit."), strongPara("", "Forget the link", ": the project stays here and is no longer connected.")],
            buttons: [{ label: "Cancel", kind: "plain", result: "cancel", initialFocus: true }, { label: "Forget the link", kind: "plain", result: "forget" }, { label: "Store again", kind: "primary", result: "again" }]
        }).result;
        return r === "again" || r === "forget" ? r : "cancel";
    },

    async confirmUpdate(name: string): Promise<boolean> {
        addGitStyle();
        const r = await openDialog({
            id: "esp-gs-update", title: "Update from the repository?",
            body: [strongPara("", cleanName(name), " was changed in the repository. This device's copy has not changed since the last sync, so nothing is lost.")],
            buttons: [{ label: "Cancel", kind: "plain", result: "cancel" }, { label: "Update", kind: "primary", result: "update", initialFocus: true }]
        }).result;
        return r === "update";
    }
};

/** The text under a project's name in the Repository dialog. */
export function rowSub(board: string, state: SyncState | "device-only", extra = ""): string {
    const parts = [boardTitle(board), state === "device-only" ? "not on this device" : stateText(state), extra].filter(Boolean);
    return parts.join(" - ");
}
