// provider.ts - what the rest of the studio may ask of a git hosting service, and the rules every provider must obey.
//
// Only github.ts implements it today; service.ts and the other modules know nothing but this interface, so another host
// (GitLab, Gitea) only needs another implementation. This file also holds THE write guard: every path a provider writes or
// deletes passes `assertOwnPath`, which allows the prefix `espblocks/` and nothing else (the repository may be shared with other
// applications and their files must never be touched). Pure module (no DOM, no network).

import { MARKER_NAME, PREFIX, README_NAME, badProjectPath } from "./layout";

/** Kinds of failure the UI reacts to differently. */
export type ErrorKind = "network" | "auth" | "forbidden" | "notfound" | "ratelimit" | "moved" | "empty" | "invalid" | "server" | "refused" | "unsafe";

/** An error with a plain-English text that never contains the token. */
export class GitStoreError extends Error {
    constructor(public kind: ErrorKind, message: string, public status = 0) {
        super(message);
        this.name = "GitStoreError";
    }
}

/** What GET repository tells. */
export interface RepoInfo {
    fullName: string;
    private: boolean;
    archived: boolean;
    defaultBranch: string;
    /** undefined when GitHub did not report the permissions of the token. */
    canPush: boolean | undefined;
}

/** One file or folder below `espblocks/` in the repository. `path` is relative to `espblocks/`. */
export interface RemoteNode {
    path: string;
    type: "blob" | "tree";
    mode: string;
    sha: string;
    /** Size in bytes (files only; the tree listing carries it, so size limits apply before anything is downloaded). */
    size?: number;
}

/** The state of the repository at one moment. */
export interface Snapshot {
    /** Head commit sha, null for an empty repository. */
    head: string | null;
    /** Sha of the root tree of the head commit. */
    rootTree: string | null;
    /** Everything below `espblocks/` (empty when the folder does not exist). */
    nodes: RemoteNode[];
}

/** One change of a commit: write the text, or delete the path (content null). */
export interface Change {
    /** Full repository path, must start with `espblocks/`. */
    path: string;
    content: string | null;
    /** True when `path` is a whole folder to remove. */
    folder?: boolean;
}

/** What a provider offers. */
export interface RepoProvider {
    /** Reads the repository facts (also the check that the token works). */
    repoInfo(): Promise<RepoInfo>;
    /** True when the token can reach more than this one repository (best effort, false when unknown). */
    reachesOtherRepos(): Promise<boolean>;
    /** Reads head and the `espblocks/` tree. */
    snapshot(): Promise<Snapshot>;
    /** Text of a blob (strict UTF-8). */
    readBlob(sha: string): Promise<string>;
    /** Creates the very first commit of an empty repository holding only the marker file. */
    bootstrap(path: string, content: string, message: string): Promise<void>;
    /**
     * Writes the changes as ONE commit on top of `base` (never forced). Throws GitStoreError("moved") when the branch moved
     * meanwhile. Returns the new head commit sha.
     */
    commit(base: Snapshot, changes: Change[], message: string): Promise<string>;
}

/** Throws unless `path` is a file or folder below the prefix (the write guard; see the header comment). */
export function assertOwnPath(path: string): void {
    const ok = typeof path === "string" && path.startsWith(PREFIX) && path.length > PREFIX.length &&
        !path.includes("\\") && !path.includes("//") && !path.endsWith("/") &&
        path.split("/").every(s => s !== "" && s !== "." && s !== "..") && !/[\u0000-\u001f]/.test(path);
    if (!ok) throw new GitStoreError("unsafe", "Refused to change a path outside the espblocks folder.");
}

/**
 * The extra guard of a folder delete: the path must be exactly `espblocks/<one project folder>` (a single safe segment, never
 * the marker or the readme, never `espblocks` itself or anything deeper). Throws before any request is sent.
 */
export function assertOwnFolder(path: string): void {
    assertOwnPath(path);
    const name = path.slice(PREFIX.length);
    if (name.includes("/") || name === MARKER_NAME || name === README_NAME || badProjectPath(name)) {
        throw new GitStoreError("unsafe", "Refused to delete anything but one project folder of the espblocks folder.");
    }
}
