// sync-map.ts - the local record that ties a project of this device to its folder in the repository.
//
// Stored in localStorage `espblocks.git.map` (no token, nothing secret):
//   { repo: "owner/name", projects: { <headerId>: { repoId, folder, board, baseTree, baseCommit, syncedAt, skipSecretAsk } } }
// `baseTree` is the git tree sha of the project folder at the last successful sync: the reference for "changed here" and
// "changed in the repository" (state.ts). A map written for another repository is ignored (the marks would be wrong).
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

/** All links of this device for one repository. */
export class SyncMap {
    private repo = "";
    private links: { [headerId: string]: Link } = {};

    constructor(private storage: StorageLike) { }

    /** Loads the map for `repo`; links saved for another repository are dropped. */
    load(repo: string): void {
        this.repo = repo;
        this.links = {};
        try {
            const raw = JSON.parse(this.storage.getItem(MAP_KEY) || "null");
            if (raw && raw.repo === repo && raw.projects && typeof raw.projects === "object") {
                for (const id of Object.keys(raw.projects)) {
                    const l = raw.projects[id];
                    if (l && typeof l.repoId === "string" && typeof l.folder === "string") {
                        this.links[id] = { repoId: l.repoId, folder: l.folder, board: String(l.board || ""), baseTree: typeof l.baseTree === "string" ? l.baseTree : null,
                            baseCommit: String(l.baseCommit || ""), syncedAt: Number(l.syncedAt) || 0, skipSecretAsk: l.skipSecretAsk === true };
                    }
                }
            }
        } catch (e) { /* damaged map: start empty, projects stay as they are */ }
        this.save();
    }

    private save(): void {
        this.storage.setItem(MAP_KEY, JSON.stringify({ repo: this.repo, projects: this.links }));
    }

    get(headerId: string): Link | undefined {
        return this.links[headerId];
    }

    set(headerId: string, link: Link): void {
        this.links[headerId] = link;
        this.save();
    }

    remove(headerId: string): void {
        delete this.links[headerId];
        this.save();
    }

    /** The header id linked to a repository id, if any. */
    headerOf(repoId: string): string | undefined {
        return Object.keys(this.links).find(id => this.links[id].repoId === repoId);
    }

    /** All header ids that have a link. */
    ids(): string[] {
        return Object.keys(this.links);
    }
}
