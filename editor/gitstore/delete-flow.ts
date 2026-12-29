// delete-flow.ts - deleting a project in the repository: the delete question of a stored project ("Only on this device" /
// "On this device and in the repository") and the delete question of a repository card.
//
// This file never talks to the network itself and never builds a path: it asks the service (service.ts) to inspect the repository
// and to delete the folder that the verified listing named, and it decides what the user is told. The rules it keeps:
//   - the repository is read fresh before the question is shown; the delete only happens for exactly the folder content that was
//     shown (service.deleteProject compares the tree sha); when it changed meanwhile nothing is deleted and the question is asked again;
//   - repository first, then the local copy; a failed or unclear repository result keeps the local copy and says so; a repository
//     delete that worked followed by a failing local delete is reported exactly like that;
//   - one action at a time (the lock of index.ts), a dialog closes once so a double click runs once;
//   - "Only on this device" is preselected, Cancel has the initial focus; the red button says what will happen;
//   - folders with problems and repositories the token cannot write to are not offered for deletion.
// All texts that may come from outside (names, GitHub messages) go in with textContent.

import { CardInfo, DeleteFlow, when } from "../project-cards";
import { DialogButton, el, openDialog, showBusy } from "../card-dialog";
import { cleanName } from "./layout";
import { GitStoreError } from "./provider";
import { DeleteOutcome, DeleteTarget, GitService, RemoteProject, deleteTargetOf, shortSha } from "./service";
import { SyncState } from "./state";
import { addGitStyle, boardTitle, errorText, para, toast } from "./ui-common";

/** What the flows need from the controller (index.ts). */
export interface DeleteHost {
    /** The service when the storage works and is connected, else null. */
    service(): GitService | null;
    /** Takes the single-action lock of the storage; null while another action runs. The returned function releases it. */
    lock(): (() => void) | null;
    /** The repository or this device changed: marks and cards must be drawn again. */
    changed(): void;
    /** Reads the repository again without asking anything (after a failure, so the cards show the truth). */
    reread(): void;
}

/** What the repository looked like when the question was prepared. */
interface Look {
    /** Set when the repository may be deleted from; absent = only the plain question (with `note` as the reason). */
    target?: DeleteTarget;
    note?: string;
    name: string;
    board: string;
    state: SyncState;
    isPublic: boolean;
}

/** Runs `job` behind the busy layer. */
async function withBusy<T>(text: string, job: () => Promise<T>): Promise<T> {
    const hide = showBusy(text);
    try { return await job(); } finally { hide(); }
}

/** The reason why the repository cannot be changed with this token, or null when it can (as far as is known before the write). */
function writeProblem(s: GitService): string | null {
    if (s.info && s.info.archived) return "The repository is archived and cannot be changed.";
    if (s.info && s.info.canPush === false) return "The token can only read this repository (needed: Contents - Read and write).";
    return null;
}

/** Reads the repository fresh and decides what may be offered for the linked project `id`. */
async function lookAtLinked(s: GitService, info: CardInfo): Promise<Look> {
    const base = { name: cleanName(info.name), board: "", state: "unknown" as SyncState, isPublic: false };
    try { await s.refresh(); } catch (e) {
        return { ...base, note: `The repository could not be read (${errorText(e)}) Its copy stays in the repository; the project is only deleted on this device.` };
    }
    const link = s.map.get(info.id);
    const listed = link && s.listing ? s.listing.projects.find(q => q.folder === link.folder) : undefined;   // the folder as listed, whoever it belongs to
    const remote = s.remoteOf(info.id);
    const state = await s.stateOf(info.id);
    const look: Look = { ...base, board: remote ? remote.board : "", state, isPublic: !!s.info && !s.info.private };
    const blocked = writeProblem(s);
    if (listed && listed.problem && !remote) return { ...look, note: `The folder of this project in the repository has a problem (${listed.problem.replace(/\.$/, "")}). The studio does not delete such folders; deleting here keeps it in the repository.` };
    if (!remote) return { ...look, note: "This project is not in the repository any more (its folder is gone or holds another project). Deleting it here changes nothing there." };
    if (remote.problem) return { ...look, note: `The folder of this project in the repository has a problem (${remote.problem.replace(/\.$/, "")}). The studio does not delete such folders; deleting here keeps it in the repository.` };
    if (blocked) return { ...look, note: blocked + " The project is only deleted on this device and stays in the repository." };
    const target = deleteTargetOf(remote);
    if (!target) return { ...look, note: "The project in the repository cannot be identified for certain, so it is only deleted on this device." };
    return { ...look, target };
}

/** The sentences that go with the second choice (what is lost in addition). */
function warningsFor(state: SyncState): string[] {
    const out: string[] = [];
    if (state === "remote" || state === "conflict") out.push("The repository version changed since this device last synced it (for example on another device). It is deleted as it is now.");
    if (state === "local" || state === "conflict") out.push("Changes of this device that were never uploaded are lost too.");
    return out;
}

/** The history sentence (the studio cannot bring older versions back). */
function historyText(isPublic: boolean): string {
    return "Older versions stay in the git history of the repository, but the studio cannot bring them back." + (isPublic ? " The repository is public: they stay visible to everyone there." : "");
}

/** One radio choice with a title, a description and optional warnings. */
function choiceNode(value: string, title: string, text: string, checked: boolean, warnings: string[]): HTMLLabelElement {
    const label = el("label", "esp-dlg-choice");
    const input = el("input");
    input.type = "radio";
    input.name = "esp-delete-where";
    input.value = value;
    input.checked = checked;
    const box = el("span");
    box.append(el("span", "esp-dlg-choice-title", title), el("span", "esp-dlg-choice-text", text));
    for (const w of warnings) box.appendChild(el("span", "esp-dlg-choice-warn", w));
    label.append(input, box);
    return label;
}

/** The question of a stored project with the choice. Resolves "cancel", "device" or "both". */
async function askWhere(info: CardInfo, look: Look): Promise<"cancel" | "device" | "both"> {
    addGitStyle();
    const intro = el("p");
    intro.append("Project ", el("strong", "", `\u201c${info.name || "Untitled"}\u201d`), `, last changed ${when(info.time)}. This cannot be undone.`);   // at the top: always in view, also in a short window
    const group = el("fieldset", "esp-dlg-choices");
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", "Where to delete the project");
    const device = choiceNode("device", "Only on this device", "The project stays in the repository. You can open it again from its card on the home page or from Repository.", true, []);
    const both = choiceNode("both", "On this device and in the repository", "The project's folder is removed from the repository in one commit. " + historyText(look.isPublic), false, warningsFor(look.state));
    group.append(device, both);
    const chosen = (): "device" | "both" => both.querySelector("input")!.checked ? "both" : "device";
    const buttons: DialogButton[] = [
        { label: "Cancel", kind: "plain", result: "cancel", initialFocus: true },
        { label: "Delete on this device", kind: "danger", result: "delete", text: () => chosen() === "both" ? "Delete here and in the repository" : "Delete on this device" }
    ];
    // a wide box: the long red label and the warnings need the room, a short window then scrolls less
    const handle = openDialog({ id: "esp-delete-dialog", title: "Delete this project?", body: [intro, group], buttons, wide: true });
    group.addEventListener("change", () => {
        handle.refresh();
        if (chosen() === "both") both.scrollIntoView({ block: "nearest" });                // the warnings of the choice must be in view
    });
    const r = await handle.result;
    return r === "delete" ? chosen() : "cancel";
}

/** The question of a repository card. Resolves true when the user wants the folder deleted. */
async function askRepoCard(look: Look, repo: string): Promise<boolean> {
    addGitStyle();
    const intro = el("p");
    intro.append("Project ", el("strong", "", `\u201c${look.name || "Untitled"}\u201d`), ` is stored in ${repo}${boardTitle(look.board) ? " (" + boardTitle(look.board) + ")" : ""} and is not on this device.`);
    const body = [intro, para("Its folder is removed from the repository in one commit. " + historyText(look.isPublic)), para("This cannot be undone in the studio.")];
    const buttons: DialogButton[] = [
        { label: "Cancel", kind: "plain", result: "cancel", initialFocus: true },
        { label: "Delete in the repository", kind: "danger", result: "delete" }
    ];
    return await openDialog({ id: "esp-delete-repo-dialog", title: "Delete this project from the repository?", body, buttons }).result === "delete";
}

/** An error box of this flow (alert dialog with an OK button). */
async function say(title: string, lines: string[]): Promise<void> {
    addGitStyle();
    await openDialog({ id: "esp-gs-error", title, role: "alertdialog", body: lines.map(l => para(l)), buttons: [{ label: "OK", kind: "primary", result: "ok", initialFocus: true }] }).result;
}

/**
 * Deletes the folder. Returns the outcome, or null after a failure was shown to the user. `kept` is the sentence that says what
 * is still there after a failure ("still on this device and in the repository" / "still in the repository").
 */
async function deleteFolder(host: DeleteHost, s: GitService, target: DeleteTarget, kept: string): Promise<DeleteOutcome | null> {
    try {
        return await withBusy("Deleting in the repository\u2026", () => s.deleteProject(target));
    } catch (e) {
        // a lost connection or a server error can happen after GitHub already accepted the change: say that the result is unclear
        const unclear = e instanceof GitStoreError && (e.kind === "network" || e.kind === "server");
        // an unclear result must not repeat "Nothing was changed" (the provider's text for a lost connection says so)
        await say(unclear ? "Unclear result in the repository" : "Nothing was deleted", unclear ? [
            "It is not known whether the repository was changed: the connection or GitHub failed while deleting.",
            `${kept} Trying again is safe: if the folder is already gone it counts as done. Use Refresh in the Repository dialog to look.`
        ] : [errorText(e), kept]);
        host.reread();
        return null;
    }
}

/** Tells the user that the folder changed meanwhile (nothing was deleted). */
async function sayChanged(name: string): Promise<void> {
    await say("The project changed meanwhile", [`\u201c${name || "Untitled"}\u201d changed in the repository after the question was shown. Nothing was deleted.`, "The question is asked again with the current state."]);
}

/** The success message of a repository delete. */
function doneText(out: DeleteOutcome, name: string, where: string): string {
    return out.kind === "deleted"
        ? `Deleted \u201c${name || "Untitled"}\u201d ${where} (commit ${shortSha(out.commit)}). Older versions stay in the git history.`
        : `\u201c${name || "Untitled"}\u201d was already gone from the repository. It is deleted ${where.replace(/ and in the repository$/, "")}.`;
}

/** The delete question of a project that is on this device and linked to the repository. */
async function runLinked(host: DeleteHost, s: GitService, info: CardInfo, deleteLocal: (errorTitle: string, lead?: string) => Promise<boolean>): Promise<boolean | string | null> {
    const release = host.lock();
    if (!release) { toast("Another action is still running. Try again in a moment."); return true; }
    try {
        for (;;) {
            const look = await withBusy("Checking the repository\u2026", () => lookAtLinked(s, info));
            if (!look.target) return look.note || null;                          // the plain question follows, with the reason
            const choice = await askWhere(info, look);
            if (choice === "cancel") return true;
            if (choice === "device") { await deleteLocal("The project could not be deleted"); return true; }
            const out = await deleteFolder(host, s, look.target, "The project is still on this device and in the repository.");
            if (!out) return true;                                                // failed: the local copy stays, the user was told
            if (out.kind === "changed") { await sayChanged(look.name); continue; }
            const lead = "The project was deleted in the repository, but it could not be deleted on this device. It is still here; its cloud mark now says it was removed from the repository.";
            if (await deleteLocal("Deleted in the repository, but not on this device", lead)) {
                s.unlink(info.id);
                toast(doneText(out, look.name, "on this device and in the repository"));
            }
            host.changed();
            return true;
        }
    } finally {
        release();
        host.changed();
    }
}

/** The delete flow for the trash button of a local card (null for projects that are not linked to the repository). */
export function makeDeleteFlow(host: DeleteHost): DeleteFlow {
    return (info, deleteLocal) => {
        const s = host.service();
        return s && s.map.get(info.id) ? runLinked(host, s, info, deleteLocal) : null;
    };
}

/** Reads the repository fresh and decides whether the card's project may be deleted. */
async function lookAtFolder(s: GitService, folder: string): Promise<Look & { problem?: string }> {
    const base = { name: "", board: "", state: "unknown" as SyncState, isPublic: false };
    try { await s.refresh(); } catch (e) { return { ...base, problem: `The repository could not be read. ${errorText(e)}` }; }
    const p: RemoteProject | undefined = s.listing ? s.listing.projects.find(q => q.folder === folder) : undefined;
    if (!p) return { ...base, problem: "This project is not in the repository any more." };
    const look = { ...base, name: p.name, board: p.board, isPublic: !!s.info && !s.info.private };
    if (p.repoId && s.map.headerOf(p.repoId) && s.work.list().some(q => q.id === s.map.headerOf(p.repoId!))) {
        return { ...look, problem: "This project is on this device now. Use the trash button of its card to delete it." };
    }
    const target = deleteTargetOf(p);
    if (!target) return { ...look, problem: p.problem ? `The folder of this project has a problem (${p.problem.replace(/\.$/, "")}). The studio does not delete such folders.` : "The project cannot be identified for certain." };
    const blocked = writeProblem(s);
    return blocked ? { ...look, problem: blocked } : { ...look, target };
}

/** The trash button of a repository card: asks, then deletes the folder in the repository. */
export async function deleteRepositoryCard(host: DeleteHost, folder: string, repo: string): Promise<void> {
    const s = host.service();
    if (!s) return;
    const release = host.lock();
    if (!release) { toast("Another action is still running. Try again in a moment."); return; }
    try {
        for (;;) {
            const look = await withBusy("Checking the repository\u2026", () => lookAtFolder(s, folder));
            if (!look.target) { await say("This project cannot be deleted", [look.problem || "Nothing was deleted."]); return; }
            if (!await askRepoCard(look, repo)) return;
            const out = await deleteFolder(host, s, look.target, "The project is still in the repository.");
            if (!out) return;
            if (out.kind === "changed") { await sayChanged(look.name); continue; }
            toast(out.kind === "deleted" ? doneText(out, look.name, "in the repository") : `\u201c${look.name || "Untitled"}\u201d was already gone from the repository.`);
            return;
        }
    } finally {
        release();
        host.changed();
    }
}
