// index.ts - wires the repository storage into the editor: the header button, the cloud button on the cards, the connection.
//
// Everything here is the thin glue between the modules: the connection (token-store.ts) and the service (service.ts) are created
// here, the dialogs (connect-ui.ts, repo-ui.ts) and the card marks (card-state.ts) are given what they need. The feature switches
// itself off with a clear message when PXT's project store is not as expected (workspace-adapter.ts selfCheck); the rest of the
// studio keeps working.

import { CardInfo, setDeleteFlow, setHomeHook } from "../project-cards";
import { showBusy } from "../card-dialog";
import { installCardMarks, invalidateCardStates } from "./card-state";
import { runConnectWizard } from "./connect-ui";
import { deleteRepositoryCard, makeDeleteFlow } from "./delete-flow";
import { API_BASE, GitHubProvider } from "./github";
import { cleanName } from "./layout";
import { installRepoCards, ReadProblem, updateRepoCards } from "./repo-cards";
import { GitService, shortSha } from "./service";
import { RepoRow, dialogPrompts, openRepositoryDialog, rowSub } from "./repo-ui";
import { SyncMap } from "./sync-map";
import { GitStoreError } from "./provider";
import { ConnectionStore, Connection, StorageLike, ViewPrefs } from "./token-store";
import { addGitStyle, showInfo, showStoreError, toast } from "./ui-common";
import { stateText } from "./state";
import { SyncState } from "./state";
import { ProjectViewPort, PxtWorkspace } from "./workspace-adapter";

/** A storage object or an in-memory stand-in when the browser blocks storage. */
function safeStorage(kind: "localStorage" | "sessionStorage"): StorageLike {
    try { const s = window[kind]; s.getItem("x"); return s; } catch (e) {
        const m = new Map<string, string>();
        return { getItem: k => m.has(k) ? m.get(k)! : null, setItem: (k, v) => { m.set(k, v); }, removeItem: k => { m.delete(k); } };
    }
}

/**
 * The API address. Only a page served from this machine (the tests) may point it elsewhere with `window.__espGitApiBase`;
 * on any other host the override is ignored, so a script on a real page cannot redirect the token.
 */
function apiBase(): string {
    const override = (window as any).__espGitApiBase;
    const local = ["localhost", "127.0.0.1", "[::1]"].indexOf(location.hostname) >= 0;
    return typeof override === "string" && local ? override.replace(/\/+$/, "") : API_BASE;
}

/** The repository is read again when the home page is shown and the last attempt is older than this (milliseconds). */
const REREAD_AFTER_MS = 60000;

/** Installs the storage feature. `addButton` puts a button into the header bar. */
export function installGitStore(view: ProjectViewPort, addButton: (id: string, text: string, title: string, color: string, onClick: () => void) => void): void {
    const store = new ConnectionStore(safeStorage("localStorage"), safeStorage("sessionStorage"));
    const map = new SyncMap(safeStorage("localStorage"));
    const prefs = new ViewPrefs(safeStorage("localStorage"));
    const work = new PxtWorkspace(view);
    let service: GitService | null = null;
    let conn: Connection | null = null;
    let working = false;

    /** The service when the feature can work and is connected. */
    const active = (): GitService | null => service && work.selfCheck() === null ? service : null;

    /** Tells the user (once per page) when the browser refused to store the link of a project. */
    let warnedStorage = false;
    const warnStorage = async (): Promise<void> => {
        if (!map.failed || warnedStorage) return;
        warnedStorage = true;
        await showInfo("esp-gs-storage", "The link could not be saved", ["This browser did not allow saving the connection of your project to the repository (storage full or blocked). The upload itself worked.",
            "Until the page is closed everything works; afterwards the project may look \u201cnot stored\u201d and the next upload would create a second folder. Free some browser storage and try again."]);
    };

    /** Builds the service for a saved connection. */
    const build = (c: Connection, token: string): void => {
        conn = c;
        map.load(c.repo);
        service = new GitService(work, new GitHubProvider(c.repo, token, c.branch, apiBase()), map, dialogPrompts);
    };

    /** Runs a job behind the busy layer; returns the result, or null after showing the error. */
    const busy = async <T>(text: string, title: string, job: () => Promise<T>): Promise<T | null> => {
        const hide = showBusy(text);
        try { const r = await job(); hide(); return r; }
        catch (e) { hide(); await showStoreError(title, e); return null; }
    };

    /** The one sensible action of a project (upload, update, ask, ...). Returns true when it ran. */
    const syncProject = async (id: string, name: string): Promise<boolean> => {
        const s = active();
        if (!s || working) return false;
        working = true;
        try {
            const out = await busy("Talking to GitHub\u2026", `\u201c${cleanName(name) || "Untitled"}\u201d could not be synced`, () => s.sync(id));
            if (out) {
                if (out.message) toast(out.message);
                if (out.dropped && out.dropped.length) await showInfo("esp-gs-dropped", "Extensions left out", ["These extensions are not allowed and were left out: " + out.dropped.join(", ") + "."]);
            }
            await warnStorage();
            return !!out;
        } finally {
            working = false;
            invalidateCardStates();
            updateRepoCards();
        }
    };

    /** Opens a repository project: the linked one on this device, or a new local project. */
    const openFolder = async (folder: string): Promise<boolean> => {
        const s = active();
        if (!s) return true;
        if (working) { toast("Another action is still running. Try again in a moment."); return true; }
        working = true;
        try {
            const out = await busy("Opening the project\u2026", "The project could not be opened", () => s.openRemote(folder));
            if (!out) readQuietly();                                   // the card may be out of date (deleted elsewhere): read again
            if (!out || !out.headerId) return true;
            if (out.dropped && out.dropped.length) await showInfo("esp-gs-dropped", "Extensions left out", ["This project asked for extensions that are not allowed. They were left out: " + out.dropped.join(", ") + "."]);
            await warnStorage();
            await work.open(out.headerId);
            return false;
        } finally {
            working = false;
            invalidateCardStates();
            updateRepoCards();
        }
    };

    // ---- background reads for the repository cards: never a dialog, errors become the note of the card group ----
    let reading = false;
    let problem: ReadProblem = null;
    let lastAttempt = 0;

    /** Reads the repository without asking anything; an error is kept as `problem` (token = it no longer works). */
    const readQuietly = (): void => {
        const s = active();
        if (!s || reading) return;
        reading = true;
        lastAttempt = Date.now();
        updateRepoCards();
        s.refresh().then(() => { problem = null; }, e => {
            problem = e instanceof GitStoreError && (e.kind === "auth" || e.kind === "forbidden") ? "token" : "unreachable";
        }).then(() => { reading = false; invalidateCardStates(); updateRepoCards(); });
    };

    /** A read by the dialog or an action counts as the latest read (the cards then need no read of their own). */
    const noteRead = (ok: boolean): void => { lastAttempt = Date.now(); if (ok) problem = null; updateRepoCards(); };

    /** The rows of the Repository dialog. */
    const rows = async (): Promise<RepoRow[]> => {
        const s = service!;
        const list: RepoRow[] = [];
        const names = new Map(work.list().map(p => [p.id, p.name] as [string, string]));
        const used = new Set<string>();
        for (const p of s.listing ? s.listing.projects : []) {
            const row: RepoRow = { name: p.name, sub: "", buttons: [] };
            const id = !p.problem && p.repoId ? map.headerOf(p.repoId) : undefined;
            if (p.problem) row.sub = p.problem;
            else if (id && names.has(id)) {
                used.add(id);
                const state: SyncState = await s.stateOf(id);
                row.sub = rowSub(p.board, state, "last sync " + shortSha(map.get(id)!.baseCommit));
                row.buttons.push({ label: "Open", plain: state !== "uptodate", run: () => openFolder(p.folder) });
                const verb = ({ local: "Upload", remote: "Update", conflict: "Resolve" } as { [k: string]: string })[state];
                if (verb) row.buttons.push({ label: verb, run: async () => { await syncProject(id, names.get(id)!); return true; } });
            } else {
                row.sub = rowSub(p.board, "device-only");
                row.buttons.push({ label: "Open", run: () => openFolder(p.folder) });
            }
            list.push(row);
        }
        for (const id of map.ids()) {
            if (used.has(id) || !names.has(id) || (s.listing && s.listing.projects.some(p => p.folder === map.get(id)!.folder))) continue;
            list.push({ name: names.get(id)!, sub: stateText("removed"), buttons: [{ label: "Resolve", run: async () => { await syncProject(id, names.get(id)!); return true; } }] });
        }
        return list.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    };

    /** The Repository dialog (reads the repository first). */
    const openRepo = async (): Promise<void> => {
        const s = service!;
        noteRead(!!await busy("Reading the repository\u2026", "The repository could not be read", () => s.refresh()));   // the dialog opens anyway with the last known list
        invalidateCardStates();
        await openRepositoryDialog({
            repoName: () => conn!.repo, isPrivate: () => s.info ? s.info.private : conn!.private, branch: () => conn!.branch, rows,
            checkedAt: () => s.listing ? s.listing.checkedAt : Date.now(),
            refresh: async () => { await s.refresh(); noteRead(true); invalidateCardStates(); },
            disconnect: async () => { store.clear(); service = null; conn = null; problem = null; invalidateCardStates(); updateRepoCards(); toast("Disconnected. The token was removed from this browser."); },
            showCards: () => prefs.showCards(),
            setShowCards: on => { prefs.setShowCards(on); updateRepoCards(); }
        });
    };

    /** The connect wizard, then the first read. */
    const connect = async (): Promise<void> => {
        const result = await runConnectWizard({ initialRepo: conn ? conn.repo : (store.settings()?.repo || ""), makeProvider: (repo, token) => new GitHubProvider(repo, token, "", apiBase()) });
        if (!result) return;
        const c: Connection = { repo: result.repo, branch: result.branch, private: result.private, remember: result.remember };
        store.save(c, result.token);
        build(c, result.token);
        toast(`Connected to ${c.repo}.`);
        await openRepo();
    };

    /** The header button. */
    const onHeader = async (): Promise<void> => {
        addGitStyle();
        const problem = work.selfCheck();
        if (problem) { await showInfo("esp-gs-unavailable", "Repository storage is not available", [problem, "Everything else in the studio keeps working."]); return; }
        if (service) await openRepo(); else await connect();
    };

    // restore a saved connection (a session-only token is gone after the tab was closed: the wizard asks again)
    const saved = store.settings();
    const token = store.token();
    if (saved && token) build(saved, token);

    installCardMarks({ service: active, act: (info: CardInfo) => { void syncProject(info.id, info.name); } });
    // deleting: the lock is the same as for every other action, so nothing else runs while a delete is asked or running
    const deleteHost = {
        service: active,
        lock: (): (() => void) | null => { if (working) return null; working = true; return () => { working = false; }; },
        changed: (): void => { invalidateCardStates(); updateRepoCards(); },
        reread: (): void => readQuietly()
    };
    setDeleteFlow(makeDeleteFlow(deleteHost));
    installRepoCards({
        service: active, repoName: () => conn ? conn.repo : "", enabled: () => prefs.showCards(), reading: () => reading, problem: () => problem,
        open: folder => openFolder(folder), remove: folder => deleteRepositoryCard(deleteHost, folder, conn ? conn.repo : ""), refresh: readQuietly,
        // the home page is shown again after a while: read once more (at most one attempt per REREAD_AFTER_MS)
        homeSeen: () => { if (Date.now() - lastAttempt > REREAD_AFTER_MS) setTimeout(readQuietly, 0); }
    });
    setHomeHook(updateRepoCards);
    addButton("esp-repo-button", "Repository", "Store projects in a GitHub repository", "#455a64", () => { void onHeader(); });

    // read the repository once the home page is up, so the marks are real from the start (errors are shown when the dialog opens)
    if (service) {
        lastAttempt = Date.now();                // the first read is the one below; the re-read timer starts now
        const wait = setInterval(() => {
            if (!document.querySelector(".newprojectcard")) return;
            clearInterval(wait);
            setTimeout(readQuietly, 800);
        }, 300);
    }
}
