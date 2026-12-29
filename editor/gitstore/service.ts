// service.ts - the storage logic: read the repository, derive the state of every project, upload, update, resolve conflicts,
// open a repository project on this device. No DOM: every question to the user goes through the injected `Prompts`, the local
// project store through `WorkspacePort`, the hosting service through `RepoProvider` (so all of it is tested with fakes).
//
// Safety rules the code keeps (tested in test/gitstore/service.test.js):
//   - ONE commit per action, never forced; a moved branch is retried only while the project's own folder is unchanged,
//     otherwise the state is evaluated again (which leads to the conflict question), nothing is overwritten silently;
//   - the local copy is saved as a separate project before a conflict is resolved in favour of the repository;
//   - an upload that fails anywhere leaves the repository and the local record as they were;
//   - only paths below `espblocks/` are written (provider.assertOwnPath) and foreign files are never listed or touched;
//   - everything read from the repository passes layout.checkRemoteFiles, sanitize.sanitizeProject before it is installed;
//   - the token never enters this module.

import { blobSha, folderTreeSha } from "./gitobjects";
import { MARKER_NAME, MARKER_TEXT, PREFIX, PROJECT_FILE, README_NAME, README_TEXT, ProjectMeta, badProjectPath, checkLocalFiles, checkRemoteFiles,
    canonicalFiles, MAX_META_BYTES, cleanName, folderName, isUuid, makeMeta, newRepoId, parseMeta, projectEntries, BOARDS } from "./layout";
import { Change, GitStoreError, RemoteNode, RepoInfo, RepoProvider, Snapshot, assertOwnFolder } from "./provider";
import { sanitizeProject } from "./sanitize";
import { SecretHit, describeHits, scanSecrets } from "./secrets";
import { SyncState, deriveState } from "./state";
import { Link, SyncMap } from "./sync-map";
import { LocalProject, ProjectData, WorkspacePort } from "./workspace-adapter";

/** The answers the service may ask people for. */
export interface Prompts {
    /** A password-like text was found: continue (and maybe never ask again for this project) or cancel. */
    confirmSecrets(name: string, hits: SecretHit[]): Promise<{ go: boolean; skipAsk: boolean }>;
    /** The project changed here and in the repository. */
    chooseConflict(name: string, onlyRemote: string[]): Promise<"both" | "local" | "remote" | "cancel">;
    /** The project's folder is gone from the repository. */
    chooseRemoved(name: string): Promise<"again" | "forget" | "cancel">;
    /** Replace this device's (unchanged) copy by the repository version. */
    confirmUpdate(name: string): Promise<boolean>;
}

/** One project folder of the repository. */
export interface RemoteProject {
    folder: string;
    /** Folder tree sha. */
    treeSha: string;
    /** Repository id from the metadata (null when unreadable). */
    repoId: string | null;
    name: string;
    board: string;
    editor: string;
    /** Why the project cannot be opened (damaged, unsupported content, newer format, duplicate id); undefined = fine. */
    problem?: string;
    /** Files inside the folder (path relative to it). */
    nodes: RemoteNode[];
}

/** What a read of the repository found. */
export interface Listing {
    head: string | null;
    checkedAt: number;
    projects: RemoteProject[];
}

/** The outcome of an action, with a sentence for the user. */
export interface Outcome {
    kind: "uploaded" | "updated" | "uptodate" | "cancelled" | "unlinked" | "installed";
    message: string;
    commit?: string;
    /** Header id of an installed project. */
    headerId?: string;
    /** Extensions that were left out of a downloaded project. */
    dropped?: string[];
}

/** What a delete in the repository is allowed to touch: ONE project folder, as the user saw it. */
export interface DeleteTarget {
    /** Folder name below `espblocks/` (taken from the verified listing, never from a display name). */
    folder: string;
    /** Repository id the folder held when it was shown. */
    repoId: string;
    /** Folder tree sha when it was shown: the delete only happens while the folder still has exactly this content. */
    treeSha: string;
}

/** How a delete ended. `changed` and `gone` did not create a commit. */
export type DeleteOutcome =
    | { kind: "deleted"; commit: string; name: string }
    | { kind: "gone"; name: string }
    | { kind: "changed"; name: string };

/** The delete target of a listed project, or null when the project must not be deleted by the studio (problem, no id). */
export function deleteTargetOf(p: RemoteProject): DeleteTarget | null {
    if (p.problem || !p.repoId || !isUuid(p.repoId) || !p.folder) return null;
    return { folder: p.folder, repoId: p.repoId, treeSha: p.treeSha };
}

/** A short version of a commit sha. */
export function shortSha(sha: string | null | undefined): string {
    return sha ? sha.slice(0, 7) : "";
}

/** Commit-message-safe project name (no control characters, cut). */
function messageName(name: string): string {
    return cleanName(name).replace(/"/g, "'");
}

/** The orchestration of one connected repository. */
export class GitService {
    /** The last read of the repository (null until refresh succeeded). */
    listing: Listing | null = null;
    /** The repository facts of the last read (the live public/private flag among them). */
    info: RepoInfo | null = null;
    private lock: Promise<unknown> = Promise.resolve();

    constructor(readonly work: WorkspacePort, readonly provider: RepoProvider, readonly map: SyncMap, private prompts: Prompts, private clock: () => number = Date.now) { }

    /** Runs `job` after every earlier job finished (two taps never run two uploads at once). */
    private serial<T>(job: () => Promise<T>): Promise<T> {
        const next = this.lock.then(job, job);
        this.lock = next.catch(() => undefined);
        return next;
    }

    // ---- reading the repository ----------------------------------------------------------------------------------------

    /** Reads the repository and returns the project list; also forgets links of projects that no longer exist locally. */
    refresh(): Promise<Listing> {
        return this.serial(() => this.readRepository());
    }

    private async readRepository(): Promise<Listing> {
        this.info = await this.provider.repoInfo();
        const snap = await this.provider.snapshot();
        return this.adopt(snap, await this.projectsOf(snap));
    }

    /** Stores a read as the current listing. */
    private adopt(snap: Snapshot, projects: RemoteProject[]): Listing {
        const here = this.work.list().map(p => p.id);
        // a list that is empty may just mean "not loaded yet": links are then kept (openRemote checks again before it trusts one)
        if (here.length) for (const id of this.map.ids()) if (!here.includes(id)) this.map.remove(id);
        this.listing = { head: snap.head, checkedAt: this.clock(), projects };
        return this.listing;
    }

    /** The project folders of a snapshot, validated. Reads one small file per folder (the metadata). */
    private async projectsOf(snap: Snapshot): Promise<RemoteProject[]> {
        const out: RemoteProject[] = [];
        for (const f of snap.nodes.filter(n => n.type === "tree" && n.path.indexOf("/") < 0)) {
            const nodes = snap.nodes.filter(n => n.path.startsWith(f.path + "/")).map(n => ({ ...n, path: n.path.slice(f.path.length + 1) }));
            const rp: RemoteProject = { folder: f.path, treeSha: f.sha, repoId: null, name: cleanName(f.path), board: "", editor: "blocksprj", nodes };
            const folderProblem = badProjectPath(f.path) || checkRemoteFiles(nodes);
            const metaNode = nodes.find(n => n.path === PROJECT_FILE && n.type === "blob");
            if (folderProblem) rp.problem = folderProblem;
            else if (metaNode && metaNode.size !== undefined && metaNode.size > MAX_META_BYTES) rp.problem = "The project description is too large.";
            else if (metaNode) {
                try {
                    const m = parseMeta(await this.provider.readBlob(metaNode.sha));
                    if (m.ok) { rp.repoId = m.meta!.id; rp.name = m.meta!.name || cleanName(f.path); rp.board = m.meta!.board; rp.editor = m.meta!.editor; }
                    else rp.problem = m.reason;
                } catch (e) {
                    if (e instanceof GitStoreError && e.kind !== "invalid") throw e;       // network etc. is a real failure
                    rp.problem = "The project description is damaged.";
                }
            }
            out.push(rp);
        }
        for (const p of out) {
            if (p.repoId && !p.problem && out.filter(q => q.repoId === p.repoId).length > 1) p.problem = "Duplicate project id (two folders share one).";
        }
        return out;
    }

    /** The remote project linked to a local one: its folder, and the metadata in it must carry the linked id (else it is another project). */
    remoteOf(headerId: string): RemoteProject | undefined {
        const link = this.map.get(headerId);
        const p = link && this.listing ? this.listing.projects.find(q => q.folder === link.folder) : undefined;
        return p && p.repoId === link!.repoId ? p : undefined;
    }

    /** The folder tree sha of a link in the last read; null = gone, also when the folder now holds another project. */
    private remoteTreeOf(link: Link): string | null {
        const p = this.listing ? this.listing.projects.find(q => q.folder === link.folder) : undefined;
        return p && p.repoId === link.repoId ? p.treeSha : null;
    }

    // ---- state ---------------------------------------------------------------------------------------------------------

    /** Reads a local project in the form that is compared and stored (see layout.canonicalFiles). */
    private async readLocal(headerId: string): Promise<ProjectData | null> {
        const data = await this.work.read(headerId);
        return data ? { ...data, files: canonicalFiles(data.files) } : null;
    }

    /** The folder tree sha of the project as it would be uploaded (metadata included). */
    private async localTree(data: ProjectData, repoId: string, board: string): Promise<string> {
        return folderTreeSha(projectEntries(data.files, makeMeta(repoId, data.name, board, data.editor)));
    }

    /** The sync state of a local project against the last read of the repository. */
    async stateOf(headerId: string): Promise<SyncState> {
        const link = this.map.get(headerId);
        if (!link) return "notstored";
        const data = await this.readLocal(headerId);
        if (!data) return "unknown";
        return deriveState({
            mapped: true, localTree: await this.localTree(data, link.repoId, link.board), baseTree: link.baseTree,
            remoteTree: this.remoteTreeOf(link), remoteKnown: this.listing !== null
        });
    }

    // ---- actions -------------------------------------------------------------------------------------------------------

    /**
     * The one sensible action for the state of the project: upload, update, ask about the conflict, ask about a removed
     * folder, or report that nothing is to do. Re-reads the repository first.
     */
    sync(headerId: string): Promise<Outcome> {
        return this.serial(() => this.syncNow(headerId));
    }

    private async syncNow(headerId: string): Promise<Outcome> {
        for (let round = 0; round < 4; round++) {
            const snap = await this.provider.snapshot();
            const projects = await this.projectsOf(snap);
            this.adopt(snap, projects);
            const data = await this.readLocal(headerId);
            if (!data) throw new GitStoreError("invalid", "The project no longer exists on this device.");
            const link = this.map.get(headerId);
            const state = await this.stateOf(headerId);
            if (state === "uptodate") { this.moveBase(headerId, link, snap); return { kind: "uptodate", message: `"${cleanName(data.name)}" is up to date.` }; }
            if (state === "notstored" || state === "local") {
                const r = await this.upload(headerId, data, snap, link ?? null);
                if (r) return r;
                continue;                                                    // the folder changed while we prepared: evaluate again
            }
            if (state === "remote") {
                if (!await this.prompts.confirmUpdate(cleanName(data.name))) return { kind: "cancelled", message: "Nothing was changed." };
                const r = await this.pull(headerId, link!, data, snap, true);
                if (r) return r;
                continue;
            }
            if (state === "removed") return this.whenRemoved(headerId, link!, data, snap);
            return this.whenConflict(headerId, link!, data, snap);
        }
        throw new GitStoreError("moved", "The repository keeps changing. Try again in a moment.");
    }

    /** Records that local and remote became equal without anyone changing a file. */
    private moveBase(headerId: string, link: Link | undefined, snap: Snapshot): void {
        const remote = link ? this.remoteTreeOf(link) : null;
        if (link && remote && link.baseTree !== remote) this.map.set(headerId, { ...link, baseTree: remote, baseCommit: snap.head || "", syncedAt: this.clock() });
    }

    /** The project's folder is gone from the repository. */
    private async whenRemoved(headerId: string, link: Link, data: ProjectData, snap: Snapshot): Promise<Outcome> {
        const choice = await this.prompts.chooseRemoved(cleanName(data.name));
        if (choice === "forget") { this.map.remove(headerId); return { kind: "unlinked", message: "The link to the repository was removed. The project stays on this device." }; }
        if (choice === "cancel") return { kind: "cancelled", message: "Nothing was changed." };
        // the folder may exist but belong to ANOTHER project now: never write into it, store this project as a new one instead
        const foreign = !!this.listing && this.listing.projects.some(p => p.folder === link.folder);
        if (foreign) this.map.remove(headerId);
        const r = await this.upload(headerId, data, snap, foreign ? null : link);
        if (!r) throw new GitStoreError("moved", "The repository changed meanwhile. Try again.");
        return r;
    }

    /** Changed here and in the repository: ask, then do what was chosen. */
    private async whenConflict(headerId: string, link: Link, data: ProjectData, snap: Snapshot): Promise<Outcome> {
        const name = cleanName(data.name);
        const remote = this.listing!.projects.find(p => p.folder === link.folder)!;
        const known = new Set([...Object.keys(data.files), PROJECT_FILE]);
        // files that exist only in the repository's folder would disappear from it when this device's version is uploaded
        const onlyRemote = remote.nodes.filter(n => n.type === "blob" && !known.has(n.path)).map(n => n.path).sort();
        const choice = await this.prompts.chooseConflict(name, onlyRemote);
        if (choice === "cancel") return { kind: "cancelled", message: "Nothing was changed." };
        if (choice === "remote") {
            await this.work.install(`${name} (before update)`, data.editor, data.files);            // the local version is kept as a copy FIRST
            const r = await this.pull(headerId, link, data, snap, false);
            if (!r) throw new GitStoreError("moved", "The repository changed meanwhile. Nothing was replaced; try again.");
            return { ...r, message: `Replaced by the repository version. Your version is kept as "${name} (before update)".` };
        }
        if (choice === "both") {
            const copy = await this.installRemote(remote, `${name} (repository)`, false);
            const r = await this.upload(headerId, data, snap, link);
            if (!r) throw new GitStoreError("moved", "The repository changed meanwhile. The repository version was kept as a copy; try again.");
            return { ...r, message: `Uploaded your version. The repository version is kept here as "${name} (repository)".`, headerId: copy.headerId };
        }
        const r = await this.upload(headerId, data, snap, link);                              // "local": the old version stays in the history
        if (!r) throw new GitStoreError("moved", "The repository changed meanwhile. Try again.");
        return { ...r, message: "Uploaded your version. The previous repository version stays in the history." };
    }

    /**
     * Writes the project as ONE commit on top of what `snap0` showed. Returns null when the project's folder changed in the
     * repository while the commit was prepared (the caller evaluates the state again, so a newer remote version is never
     * overwritten without the user having seen it).
     */
    private async upload(headerId: string, data: ProjectData, snap0: Snapshot, link: Link | null): Promise<Outcome | null> {
        const tooBig = checkLocalFiles(data.files);
        if (tooBig) throw new GitStoreError("refused", tooBig);
        const info = await this.provider.repoInfo();
        this.info = info;
        if (info.archived) throw new GitStoreError("refused", "The repository is archived and cannot be changed.");
        if (info.canPush === false) throw new GitStoreError("forbidden", "The token cannot write to this repository. Needed: Contents - Read and write.");
        const hits = scanSecrets(data.files);
        if (hits.length && !info.private) {
            throw new GitStoreError("refused", `This repository is public and the project looks like it contains a password (${describeHits(hits)}). The upload was blocked.`);
        }
        let skipAsk = !!(link && link.skipSecretAsk);
        if (hits.length && !skipAsk) {
            const answer = await this.prompts.confirmSecrets(cleanName(data.name), hits);
            if (!answer.go) return { kind: "cancelled", message: "Nothing was uploaded." };
            skipAsk = answer.skipAsk;                                                // stored in the link once the upload worked
        }
        // identity of the project in the repository
        let repoId = link ? link.repoId : newRepoId();
        let folder = link ? link.folder : folderName(data.name, repoId);
        const board = link ? this.currentBoardFor(link) : this.work.board();
        let snap = snap0;
        const expected = link ? this.remoteTreeOf(link) : null;
        if (!link && snap.nodes.some(n => n.path === folder)) { repoId = newRepoId(); folder = folderName(data.name, repoId); }
        const meta = makeMeta(repoId, data.name, board, data.editor);
        const entries = projectEntries(data.files, meta);
        const localTree = await folderTreeSha(entries);
        for (let tries = 0; ; tries++) {
            if (snap.head === null) { await this.provider.bootstrap(PREFIX + MARKER_NAME, MARKER_TEXT, "Create the espblocks folder"); snap = await this.provider.snapshot(); }
            const changes = await this.changesFor(snap, folder, entries);
            if (!changes.length) break;
            try {
                const head = await this.provider.commit(snap, changes, `${link || expected ? "Update" : "Add"} project "${messageName(data.name)}" (${meta.board})`);
                return this.uploaded(headerId, { repoId, folder, board: meta.board, baseTree: localTree, baseCommit: head, syncedAt: this.clock(), skipSecretAsk: skipAsk }, data.name, head, link === null);
            } catch (e) {
                if (!(e instanceof GitStoreError) || e.kind !== "moved") throw e;
                if (tries >= 3) throw new GitStoreError("moved", "The repository keeps changing. Try again in a moment.");
                snap = await this.provider.snapshot();                                   // someone committed: look again
                const now = (snap.nodes.find(n => n.path === folder && n.type === "tree") || { sha: null }).sha;
                if (now !== expected) return null;                                        // OUR folder changed: decide again with the user
            }
        }
        // nothing to write: the repository already holds exactly this
        this.map.set(headerId, { repoId, folder, board: meta.board, baseTree: localTree, baseCommit: snap.head || "", syncedAt: this.clock(), skipSecretAsk: skipAsk });
        this.patchListing(folder, repoId, localTree, data.name, meta.board, data.editor);
        return { kind: "uptodate", message: `"${cleanName(data.name)}" is up to date.` };
    }

    /** The board a linked project was last stored with (falls back to the current one). */
    private currentBoardFor(link: Link): string {
        return BOARDS.includes(link.board) ? link.board : this.work.board();
    }

    /** Brings the last read up to date with our own commit (the next read must not be needed to show "up to date"). */
    private patchListing(folder: string, repoId: string, treeSha: string, name: string, board: string, editor: string): void {
        if (!this.listing) return;
        const p = this.listing.projects.find(q => q.folder === folder);
        if (p) { p.treeSha = treeSha; p.repoId = repoId; p.problem = undefined; }
        else this.listing.projects.push({ folder, treeSha, repoId, name: cleanName(name), board, editor, nodes: [] });
    }

    /** Records a successful commit. */
    private uploaded(headerId: string, link: Link, name: string, head: string, created: boolean): Outcome {
        this.map.set(headerId, link);
        this.patchListing(link.folder, link.repoId, link.baseTree!, name, link.board, "blocksprj");
        return { kind: "uploaded", commit: head, message: `${created ? "Uploaded" : "Updated"} "${cleanName(name)}" in the repository (commit ${shortSha(head)}).` };
    }

    /** The entries to write so that the folder equals `entries` (only changed files; the marker and readme when missing). */
    private async changesFor(snap: Snapshot, folder: string, entries: { [path: string]: string }): Promise<Change[]> {
        const remote = new Map<string, string>();
        for (const n of snap.nodes) if (n.type === "blob" && n.path.startsWith(folder + "/")) remote.set(n.path.slice(folder.length + 1), n.sha);
        const changes: Change[] = [];
        for (const path of Object.keys(entries).sort()) {
            if (remote.get(path) !== await blobSha(entries[path])) changes.push({ path: `${PREFIX}${folder}/${path}`, content: entries[path] });
        }
        for (const path of Array.from(remote.keys()).sort()) if (!(path in entries)) changes.push({ path: `${PREFIX}${folder}/${path}`, content: null });
        if (changes.length) {
            if (!snap.nodes.some(n => n.path === MARKER_NAME)) changes.push({ path: PREFIX + MARKER_NAME, content: MARKER_TEXT });
            if (!snap.nodes.some(n => n.path === README_NAME)) changes.push({ path: PREFIX + README_NAME, content: README_TEXT });
        }
        return changes;
    }

    // ---- download ------------------------------------------------------------------------------------------------------

    /** Reads and sanitises the files of a remote project (all text, project description left out). */
    private async readRemote(remote: RemoteProject): Promise<{ files: { [name: string]: string }; dropped: string[]; warnings: string[] }> {
        if (remote.problem) throw new GitStoreError("invalid", remote.problem);
        const files: { [name: string]: string } = {};
        for (const n of remote.nodes) if (n.type === "blob" && n.path !== PROJECT_FILE) files[n.path] = await this.provider.readBlob(n.sha);
        const clean = sanitizeProject(files);
        if (clean.error) throw new GitStoreError("invalid", clean.error);
        return { files: clean.files, dropped: clean.dropped, warnings: clean.warnings };
    }

    /** Installs a remote project as a new local project; `link` = remember the connection (false: a plain copy). */
    private async installRemote(remote: RemoteProject, name: string, link: boolean): Promise<Outcome> {
        const got = await this.readRemote(remote);
        const headerId = await this.work.install(name, remote.editor, got.files);
        if (link && remote.repoId) {
            if (BOARDS.includes(remote.board)) this.work.setBoard(remote.board);
            this.map.set(headerId, { repoId: remote.repoId, folder: remote.folder, board: remote.board, baseTree: remote.treeSha, baseCommit: this.listing?.head || "", syncedAt: this.clock() });
        }
        return { kind: "installed", headerId, dropped: got.dropped, message: `Opened "${name}" from the repository.` };
    }

    /**
     * Opens a project of the repository on this device: the linked local project when there is one, else a new local project
     * (the board of the project is selected).
     */
    openRemote(folder: string): Promise<Outcome> {
        return this.serial(async () => {
            const snap = await this.provider.snapshot();
            this.adopt(snap, await this.projectsOf(snap));
            const remote = this.listing!.projects.find(p => p.folder === folder);
            if (!remote || remote.problem) throw new GitStoreError("invalid", remote?.problem || "The project is not in the repository any more.");
            let existing = remote.repoId ? this.map.headerOf(remote.repoId) : undefined;
            if (existing && !this.work.list().some(p => p.id === existing)) { this.map.remove(existing); existing = undefined; }   // the local project is gone
            if (existing) {
                const link = this.map.get(existing)!;
                if (BOARDS.includes(link.board)) this.work.setBoard(link.board);
                return { kind: "installed" as const, headerId: existing, message: "" };
            }
            return this.installRemote(remote, remote.name || "Untitled", true);
        });
    }

    /**
     * Replaces the local project by the repository version. `onlyIfUnchanged` = the local copy must still equal the
     * recorded base (it was checked as "up to date with the base"); returns null when it does not (re-evaluate).
     */
    private async pull(headerId: string, link: Link, data: ProjectData, snap: Snapshot, onlyIfUnchanged: boolean): Promise<Outcome | null> {
        const remote = this.remoteOf(headerId);                                                     // null when the folder holds another project
        if (!remote) return null;
        const got = await this.readRemote(remote);
        if (onlyIfUnchanged) {
            const again = await this.readLocal(headerId);                                           // nothing may have changed since the check
            if (!again || await this.localTree(again, link.repoId, link.board) !== link.baseTree) return null;
        }
        await this.work.replace(headerId, remote.name || data.name, got.files);
        this.map.set(headerId, { ...link, board: remote.board || link.board, baseTree: remote.treeSha, baseCommit: snap.head || "", syncedAt: this.clock() });
        return { kind: "updated", dropped: got.dropped, message: `Updated "${cleanName(remote.name || data.name)}" from the repository.` };
    }

    /**
     * Deletes ONE project folder of the repository in ONE commit (never forced). Nothing is deleted unless the folder, read fresh
     * right now, still holds the project and the content that `target` describes:
     *   - folder missing: `gone` (it is done, no commit);
     *   - another project, a problem, or another tree sha: `changed` (nothing deleted; the caller asks the user again);
     *   - the branch moved: read again and re-check; only when THIS folder is unchanged the delete is retried.
     * The links of local projects are not touched here (the caller decides after the local delete).
     */
    deleteProject(target: DeleteTarget): Promise<DeleteOutcome> {
        return this.serial(() => this.deleteNow(target));
    }

    private async deleteNow(target: DeleteTarget): Promise<DeleteOutcome> {
        // the path comes from the verified target; an empty or odd one is refused before the first request
        if (!target || typeof target.folder !== "string" || !isUuid(target.repoId) || !/^[0-9a-f]{40}$/.test(String(target.treeSha))) {
            throw new GitStoreError("unsafe", "Refused to delete: the project folder is not known for certain.");
        }
        const path = PREFIX + target.folder;
        assertOwnFolder(path);
        const info = await this.provider.repoInfo();
        this.info = info;
        if (info.archived) throw new GitStoreError("refused", "The repository is archived and cannot be changed.");
        if (info.canPush === false) throw new GitStoreError("forbidden", "The token cannot write to this repository. Needed: Contents - Read and write.");
        for (let tries = 0; ; tries++) {
            const snap = await this.provider.snapshot();                               // fresh state right before the delete
            const projects = await this.projectsOf(snap);
            this.adopt(snap, projects);
            const p = projects.find(q => q.folder === target.folder);
            if (!snap.head || !p) return { kind: "gone", name: cleanName(target.folder) };
            if (p.problem || p.repoId !== target.repoId || p.treeSha !== target.treeSha) return { kind: "changed", name: p.name };
            try {
                const head = await this.provider.commit(snap, [{ path, content: null, folder: true }], `Delete project "${messageName(p.name)}" (${p.board || "iotbit"})`);
                this.listing!.projects = this.listing!.projects.filter(q => q.folder !== target.folder);   // no stale card, no stale mark
                this.listing!.head = head;
                return { kind: "deleted", commit: head, name: p.name };
            } catch (e) {
                if (!(e instanceof GitStoreError) || e.kind !== "moved") throw e;
                if (tries >= 3) throw new GitStoreError("moved", "The repository keeps changing. Nothing was deleted; try again in a moment.");
                // the branch moved: loop = read again and check this folder before trying once more
            }
        }
    }

    /** Removes the link of a project (it stays on the device). */
    unlink(headerId: string): void {
        this.map.remove(headerId);
    }

    /** Local projects of this device (for the lists). */
    localProjects(): LocalProject[] {
        return this.work.list();
    }
}
