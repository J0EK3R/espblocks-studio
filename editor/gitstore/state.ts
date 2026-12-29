// state.ts - the sync state of one project, derived from three git tree shas (pure logic, no DOM, no network).
//
//   localTree  = tree sha of the project computed from the files on this device
//   baseTree   = tree sha of the project folder at the last successful sync (null: never synced)
//   remoteTree = tree sha of the project folder in the repository now (null: no such folder)
//
// The table (every row is covered by test/gitstore/state.test.js):
//   mapped, local == base, remote == base   up to date
//   mapped, local != base, remote == base   changed on this device  -> upload
//   mapped, local == base, remote != base   changed in the repository -> update
//   mapped, both differ, local == remote    up to date (converged; the base is moved silently, nothing is lost)
//   mapped, both differ, local != remote    conflict
//   mapped, remote folder missing           removed from the repository
//   not mapped                              not stored (the card never offers an update for it)
// `unknown` is used while the repository has not been read in this session (or was unreachable).

/** The six marks of a card plus "unknown" (not checked yet). */
export type SyncState = "notstored" | "uptodate" | "local" | "remote" | "conflict" | "removed" | "unknown";

/** What the derivation needs to know. */
export interface StateInput {
    mapped: boolean;
    localTree: string;
    baseTree: string | null;
    /** Folder tree sha in the repository, null = the folder does not exist. */
    remoteTree: string | null;
    /** False until the repository has been read in this session. */
    remoteKnown: boolean;
}

/** Derives the state of a project. */
export function deriveState(i: StateInput): SyncState {
    if (!i.mapped) return "notstored";
    if (!i.remoteKnown) return i.baseTree !== null && i.localTree !== i.baseTree ? "local" : "unknown";
    if (i.remoteTree === null) return "removed";
    // an unknown base (a mapping without a base) is treated as the worst case: both changed unless the two sides are equal
    if (i.localTree === i.remoteTree) return "uptodate";
    if (i.baseTree === null) return "conflict";
    const localChanged = i.localTree !== i.baseTree;
    const remoteChanged = i.remoteTree !== i.baseTree;
    if (localChanged && remoteChanged) return "conflict";
    if (localChanged) return "local";
    if (remoteChanged) return "remote";
    return "uptodate";
}

/** The plain-English text of a state (for the card's label and the Repository dialog). */
export function stateText(s: SyncState): string {
    switch (s) {
        case "notstored": return "not stored in the repository";
        case "uptodate": return "up to date";
        case "local": return "changed here";
        case "remote": return "changed in the repository";
        case "conflict": return "changed here and in the repository";
        case "removed": return "removed from the repository";
        default: return "not checked yet";
    }
}

/** What a tap on the cloud button does in each state (a short verb phrase). */
export function stateAction(s: SyncState): string {
    switch (s) {
        case "notstored": return "upload";
        case "local": return "upload the changes";
        case "remote": return "update from the repository";
        case "conflict": return "resolve the conflict";
        case "removed": return "decide what to do";
        case "uptodate": return "show details";
        default: return "check the repository";
    }
}
