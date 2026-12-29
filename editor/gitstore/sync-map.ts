// sync-map.ts - the local record that ties a project of this device to its folder in the repository.
//
// Stored in localStorage `espblocks.git.map` (no token, nothing secret):
//   { repo: "owner/name", projects: { <headerId>: { repoId, folder, board, baseTree, baseCommit, syncedAt, skipSecretAsk } } }
// `baseTree` is the git tree sha of the project folder at the last successful sync: the reference for "changed here" and
// "changed in the repository" (state.ts). A map written for another repository is ignored (the marks would be wrong).
//
// Several tabs share the storage: every read looks at the stored text again and every change is merged PER ENTRY into a fresh
// read, so a second tab never erases the links of the first. A storage that refuses writes (full, blocked) does not break
// anything: the links are kept in memory for this tab and `failed` tells the caller to warn the user that they were not saved.
// Pure module apart from the injected storage.

import { StorageLike } from "./token-store";

/** The record of one linked project. */
export interface Link {
    repoId: string;
    folder: string;
    /** Board stored in the repository metadata at the last sync (the board of the card's project). */
    board: string;
    baseTree: string | null;
    baseCommit: string;
    /** Milliseconds since 1970 of the last sync. */
    syncedAt: number;
    /** The user chose "do not ask again" for the password warning of this project. */
    skipSecretAsk?: boolean;
}

export const MAP_KEY = "espblocks.git.map";

type Links = { [headerId: string]: Link };

/** All links of this device for one repository. */
export class SyncMap {
    private repo = "";
    /** The last good copy; used when the storage cannot be read or written. */
    private memory: Links = {};
    /** True after a write to the storage failed (reset with `clearFailure`). */
    failed = false;

    constructor(private storage: StorageLike) { }

    /** Starts using the map for `repo`; links saved for another repository are dropped. */
    load(repo: string): void {
        this.repo = repo;
        this.memory = {};
        this.memory = this.current();
        this.write(this.memory);
    }

    /** Forgets that a write failed (after the user was told). */
    clearFailure(): void {
        this.failed = false;
    }

    /** The links in the storage right now (fresh read), else the in-memory copy. */
    private current(): Links {
        if (this.failed) return { ...this.memory };                          // the storage refuses writes: it is behind, memory is the truth
        try {
            const raw = JSON.parse(this.storage.getItem(MAP_KEY) || "null");
            if (raw && raw.repo === this.repo && raw.projects && typeof raw.projects === "object") {
                const out: Links = {};
                for (const id of Object.keys(raw.projects)) {
                    const l = raw.projects[id];
                    if (l && typeof l.repoId === "string" && typeof l.folder === "string") {
                        out[id] = { repoId: l.repoId, folder: l.folder, board: String(l.board || ""), baseTree: typeof l.baseTree === "string" ? l.baseTree : null,
                            baseCommit: String(l.baseCommit || ""), syncedAt: Number(l.syncedAt) || 0, skipSecretAsk: l.skipSecretAsk === true };
                    }
                }
                return out;
            }
        } catch (e) { /* unreadable: fall back to memory */ }
        return { ...this.memory };
    }

    private write(links: Links): void {
        this.memory = links;
        try { this.storage.setItem(MAP_KEY, JSON.stringify({ repo: this.repo, projects: links })); } catch (e) { this.failed = true; }
    }

    get(headerId: string): Link | undefined {
        return this.current()[headerId];
    }

    /** Sets one link (merged into the fresh stored map). */
    set(headerId: string, link: Link): void {
        this.write({ ...this.current(), [headerId]: link });
    }

    /** Removes one link (merged into the fresh stored map). */
    remove(headerId: string): void {
        const links = this.current();
        if (!(headerId in links)) return;
        delete links[headerId];
        this.write(links);
    }

    /** The header id linked to a repository id, if any. */
    headerOf(repoId: string): string | undefined {
        const links = this.current();
        return Object.keys(links).find(id => links[id].repoId === repoId);
    }

    /** All header ids that have a link. */
    ids(): string[] {
        return Object.keys(this.current());
    }
}
