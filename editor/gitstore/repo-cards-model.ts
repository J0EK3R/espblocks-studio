// repo-cards-model.ts - which projects of the repository get a card on the home page. Pure logic, no DOM.
//
// A repository project gets a card when this device has NO live local copy of it. "Live local copy" = the project is linked
// (sync map: repository id -> header id) AND that header still exists in the project list and was not deleted in this session.
// Projects with a problem (damaged, duplicate id, newer format, unsupported content) never get a card: they stay visible in the
// Repository dialog, which says why. The list is sorted by name like the dialog and capped, so a huge repository cannot flood
// the page.

import { RemoteProject } from "./service";

/** How many repository cards the home page shows at most. */
export const MAX_REPO_CARDS = 48;

/** One card to show. Texts are plain strings; the DOM code sets them with textContent. */
export interface RepoCard {
    /** Folder name in the repository (the key `openRemote` takes). */
    folder: string;
    name: string;
    board: string;
}

/** The decision for one listing. */
export interface RepoCardSet {
    cards: RepoCard[];
    /** Projects with a problem: not shown as cards. */
    hidden: number;
    /** Cards beyond the cap. */
    more: number;
}

/** The part of a listing used here. */
export interface ListingLike {
    projects: RemoteProject[];
}

/**
 * Chooses the cards. `headerOf` maps a repository id to the linked local header id (the sync map), `isLive` tells whether a header
 * id is a project that exists on this device now.
 */
export function cardsFor(listing: ListingLike | null, headerOf: (repoId: string) => string | undefined, isLive: (headerId: string) => boolean, cap = MAX_REPO_CARDS): RepoCardSet {
    const out: RepoCardSet = { cards: [], hidden: 0, more: 0 };
    if (!listing) return out;
    const wanted: RepoCard[] = [];
    for (const p of listing.projects) {
        if (p.problem) { out.hidden++; continue; }
        const header = p.repoId ? headerOf(p.repoId) : undefined;
        if (header && isLive(header)) continue;                 // already on this device: its own card shows it
        wanted.push({ folder: p.folder, name: p.name, board: p.board });
    }
    // stable: equal names keep the listing order (the folder name makes them unique)
    wanted.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    out.cards = wanted.slice(0, cap);
    out.more = wanted.length - out.cards.length;
    return out;
}
