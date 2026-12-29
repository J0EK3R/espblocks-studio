// token-store.ts - where the access token and the connection settings live, and the redaction of anything that might leak it.
//
// Two places exist (the user chooses at connect time):
//   "Remember on this device": localStorage key `espblocks.git.token`
//   "This session only":      sessionStorage key `espblocks.git.token` (gone when the tab closes)
// The settings (repository, branch, flags) are not secret and always live in localStorage (`espblocks.git.settings`).
// localStorage is shared by every page of the same site origin; the connect dialog says so.
// The token is never put into the DOM after it was entered, into URLs, logs, error texts or exports. `redact` removes it (and
// anything shaped like a GitHub token) from any text before it is shown. Pure module apart from the injected storages.

/** The part of a Storage object used here (tests pass a plain object). */
export interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

/** The non-secret connection settings. */
export interface Connection {
    /** "owner/name". */
    repo: string;
    branch: string;
    /** True when the repository was reported private at connect time. */
    private: boolean;
    /** True: the token sits in localStorage; false: in sessionStorage. */
    remember: boolean;
}

export const SETTINGS_KEY = "espblocks.git.settings";
export const TOKEN_KEY = "espblocks.git.token";

/** Shapes of GitHub tokens and of an Authorization header value. */
const TOKEN_PATTERNS = [/github_pat_[A-Za-z0-9_]+/g, /\bgh[pousr]_[A-Za-z0-9]+/g, /\bBearer\s+[A-Za-z0-9._~+\/=-]+/gi];

/** Replaces the token (when given) and everything shaped like a token or bearer header by `***`. */
export function redact(text: string, token?: string): string {
    let out = String(text);
    if (token && token.length >= 4) out = out.split(token).join("***");
    for (const p of TOKEN_PATTERNS) out = out.replace(p, "***");
    return out;
}

/** True for `owner/name` with the characters GitHub allows. */
export function validRepoName(text: string): boolean {
    return /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(text) && !text.endsWith(".git") && !/\/\.{1,2}$/.test(text);
}

/** Accepts `owner/name` or a github.com URL (also ending in `.git` or `/`) and returns `owner/name`, or null. */
export function parseRepoInput(text: string): string | null {
    let t = text.trim();
    const url = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s?#]+)/i.exec(t);
    if (url) t = url[1] + "/" + url[2];
    t = t.replace(/\.git$/i, "").replace(/\/+$/, "");
    return validRepoName(t) ? t : null;
}

/** Reads and writes the token and the settings. */
export class ConnectionStore {
    constructor(private local: StorageLike, private session: StorageLike) { }

    /** The saved settings or null. */
    settings(): Connection | null {
        try {
            const raw = JSON.parse(this.local.getItem(SETTINGS_KEY) || "null");
            if (!raw || typeof raw.repo !== "string" || !validRepoName(raw.repo) || typeof raw.branch !== "string") return null;
            return { repo: raw.repo, branch: raw.branch, private: raw.private === true, remember: raw.remember === true };
        } catch (e) { return null; }
    }

    /** The token from the place the settings say, or null (for example a session-only token after the tab was closed). */
    token(): string | null {
        const c = this.settings();
        if (!c) return null;
        return (c.remember ? this.local : this.session).getItem(TOKEN_KEY);
    }

    /** Saves the settings and the token in the chosen place; the other place is cleared. */
    save(c: Connection, token: string): void {
        this.local.setItem(SETTINGS_KEY, JSON.stringify(c));
        (c.remember ? this.local : this.session).setItem(TOKEN_KEY, token);
        (c.remember ? this.session : this.local).removeItem(TOKEN_KEY);
    }

    /** Removes the token and the settings (Disconnect). */
    clear(): void {
        this.local.removeItem(TOKEN_KEY);
        this.session.removeItem(TOKEN_KEY);
        this.local.removeItem(SETTINGS_KEY);
    }
}

/** Key of the display preference "show the repository's projects on the home page" ("1" / "0"; absent = on). */
export const SHOW_CARDS_KEY = "espblocks.git.showCards";

/**
 * Display preferences of the repository storage. They are not secret and not part of the connection: Disconnect keeps them.
 * A broken storage (blocked, full) never throws; the default (on) applies and a change lasts until the page is closed.
 */
export class ViewPrefs {
    private fallback: boolean | null = null;

    constructor(private local: StorageLike) { }

    /** True when the repository's projects are shown as cards on the home page (default). */
    showCards(): boolean {
        if (this.fallback !== null) return this.fallback;
        try { return this.local.getItem(SHOW_CARDS_KEY) !== "0"; } catch (e) { return true; }
    }

    /** Saves the choice. */
    setShowCards(on: boolean): void {
        this.fallback = on;
        try { this.local.setItem(SHOW_CARDS_KEY, on ? "1" : "0"); } catch (e) { /* kept in memory above */ }
    }
}
