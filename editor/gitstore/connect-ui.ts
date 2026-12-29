// connect-ui.ts - the three-page wizard that connects the studio with a GitHub repository.
//
//   1/3 Repository: create a private repository, type its name
//   2/3 Token:      create a fine-grained token limited to that repository (Contents: Read and write), paste it
//   3/3 Check:      the studio asks GitHub: repository found? private? can the token write? empty? too many repositories reachable?
//
// The token lives only in this module's closure and in the password field while page 2 is shown; the field is never filled from
// an attribute. On success the result is returned to the caller, which stores it (token-store.ts). Each page is one dialog
// (card-dialog.ts) that fits a 475 px high window: the body scrolls, the buttons stay visible.

import { DialogButton, DialogHandle, el, openDialog } from "../card-dialog";
import { GitStoreError, RepoProvider } from "./provider";
import { parseRepoInput } from "./token-store";
import { addGitStyle, linkButton, para } from "./ui-common";

/** What the wizard needs from the caller. */
export interface ConnectDeps {
    /** A provider for the check (not yet saved anywhere). `branch` is empty = the default branch. */
    makeProvider(repo: string, token: string): RepoProvider;
    /** Repository name to start with (a repeated connect). */
    initialRepo: string;
}

/** What a successful connect returns. */
export interface ConnectResult {
    repo: string;
    branch: string;
    private: boolean;
    remember: boolean;
    token: string;
}

/** One line of the check list. */
interface CheckLine {
    cls: "ok" | "warn" | "bad" | "wait";
    text: string;
}

/** The outcome of the checks of page 3. */
interface CheckOutcome {
    lines: CheckLine[];
    /** A red error: cannot connect. */
    blocked: boolean;
    isPublic: boolean;
    branch: string;
}

/** Fine-grained tokens start with `github_pat_`; a classic token (`ghp_`) is far too powerful. */
function isClassic(token: string): boolean {
    return /^gh[pousr]_/.test(token);
}

/** Asks GitHub whether the repository can be used with this token; every result becomes a line of the list. */
export async function runChecks(provider: RepoProvider, token: string, repo: string): Promise<CheckOutcome> {
    const out: CheckOutcome = { lines: [], blocked: false, isPublic: false, branch: "" };
    const add = (cls: CheckLine["cls"], text: string): void => { out.lines.push({ cls, text }); };
    if (isClassic(token)) add("warn", "This is a classic token: it can reach all your repositories. Create a fine-grained token limited to this repository instead.");
    try {
        const info = await provider.repoInfo();
        out.branch = info.defaultBranch;
        add("ok", `Repository ${repo} found, default branch ${info.defaultBranch}.`);
        if (info.archived) { add("bad", "The repository is archived and cannot be changed."); out.blocked = true; }
        if (info.private) add("ok", "The repository is private.");
        else { out.isPublic = true; add("bad", "This repository is PUBLIC: everyone can read your projects, and any WiFi password in them."); }
        if (info.canPush === false) { add("bad", "The token cannot write to this repository. It needs Repository permissions - Contents: Read and write."); out.blocked = true; }
        else if (info.canPush === undefined) add("warn", "GitHub did not say whether the token can write. The first upload will show it.");
        else add("ok", "The token can write.");
        if (!out.blocked) {
            const snap = await provider.snapshot();
            if (snap.head === null) add("warn", "The repository is empty. The first upload creates the folder espblocks with one small file.");
            else add("ok", `Found ${snap.nodes.filter(n => n.type === "tree" && n.path.indexOf("/") < 0).length} project(s) in the folder espblocks.`);
            if (await provider.reachesOtherRepos()) add("warn", "The token can reach other repositories too. Create a token that is limited to this one repository.");
        }
    } catch (e) {
        add("bad", e instanceof GitStoreError ? e.message : "The check failed.");
        out.blocked = true;
    }
    return out;
}

/** Runs the wizard; resolves with the result or null when cancelled. */
export async function runConnectWizard(deps: ConnectDeps): Promise<ConnectResult | null> {
    addGitStyle();
    let repo = deps.initialRepo;
    let token = "";
    let remember = true;
    let page = 1;
    while (page > 0) {
        if (page === 1) {
            const r: Awaited<ReturnType<typeof pageRepository>> = await pageRepository(repo);
            if (r.action === "cancel") return null;
            repo = r.repo;
            page = 2;
        } else if (page === 2) {
            const r: Awaited<ReturnType<typeof pageToken>> = await pageToken(token, remember);
            if (r.action === "cancel") return null;
            token = r.token;
            remember = r.remember;
            page = r.action === "back" ? 1 : 3;
        } else {
            const r: Awaited<ReturnType<typeof pageCheck>> = await pageCheck(deps.makeProvider(repo, token), token, repo);
            if (r.action === "cancel") return null;
            if (r.action === "back") { page = 2; continue; }
            if (r.action === "repo") { page = 1; continue; }
            return { repo, branch: r.branch, private: !r.isPublic, remember, token };
        }
    }
    return null;
}

/** Page 1: the repository name. */
async function pageRepository(initial: string): Promise<{ action: "next" | "cancel"; repo: string }> {
    const input = el("input");
    input.type = "text";
    input.value = initial;
    input.placeholder = "owner/name";
    input.setAttribute("aria-label", "Repository, owner/name");
    input.autocomplete = "off";
    input.setAttribute("autocapitalize", "off");
    input.spellcheck = false;
    const hint = el("div", "esp-dlg-hint");
    hint.setAttribute("aria-live", "polite");
    const body = [
        para("1. Create a PRIVATE repository on GitHub. Suggested name: espblocks-projects. Tick \u201cAdd a README\u201d. An existing repository that other apps use works too: the studio only uses its folder espblocks."),
        linkButton("Open github.com/new", "https://github.com/new"),
        para("2. Type its name here (owner/name, or paste the address):"),
        input, hint
    ];
    const valid = (): boolean => parseRepoInput(input.value) !== null;
    const handle = openDialog({
        id: "esp-gs-connect", title: "Connect a repository (1/3)", body, focusElement: input, wide: true,
        buttons: [{ label: "Cancel", kind: "plain", result: "cancel" }, { label: "Next", kind: "primary", result: "next", enabled: valid }],
        onEnter: () => valid() ? "next" : null
    });
    input.addEventListener("input", () => { hint.textContent = !input.value.trim() || valid() ? "" : "Use the form owner/name."; handle.refresh(); });
    const result = await handle.result;
    return { action: result === "next" ? "next" : "cancel", repo: parseRepoInput(input.value) || input.value.trim() };
}

/** Page 2: the token. */
async function pageToken(current: string, rememberNow: boolean): Promise<{ action: "next" | "back" | "cancel"; token: string; remember: boolean }> {
    const steps = el("ol", "esp-gs-steps");
    for (const text of [
        "Name: ESPBlocks Studio. Expiration: 90 days.",
        "Repository access: choose \u201cOnly select repositories\u201d and pick exactly this repository.",
        "Repository permissions: Contents = Read and write. Leave everything else on \u201cNo access\u201d (Metadata: Read-only is added by GitHub).",
        "Press \u201cGenerate token\u201d, copy the token and paste it below."
    ]) steps.appendChild(el("li", "", text));
    const input = el("input");
    input.type = "password";
    input.autocomplete = "off";
    input.setAttribute("aria-label", "Token");
    input.setAttribute("autocapitalize", "off");
    input.spellcheck = false;
    input.value = current;                                          // a property, not an attribute: the DOM text never holds the token
    const box = el("input");
    box.type = "checkbox";
    box.checked = rememberNow;
    box.id = "esp-gs-remember";
    const label = el("label", "esp-gs-label");
    label.htmlFor = box.id;
    label.append(box, el("span", "", "Remember on this device (otherwise only until this tab is closed)"));
    const body = [
        para("Create a token that only works for this repository:"),
        linkButton("Open the token page on github.com", "https://github.com/settings/personal-access-tokens/new"),
        steps, input, label,
        para("The token is kept in this browser's storage, which every page of this web site can read, and it gives access to the whole repository, not only to the folder espblocks. \u201cDisconnect\u201d removes it again.", "esp-gs-note")
    ];
    const ok = (): boolean => input.value.trim().length >= 8;
    const handle: DialogHandle = openDialog({
        id: "esp-gs-connect", title: "Connect a repository (2/3)", body, focusElement: input, wide: true,
        buttons: [{ label: "Cancel", kind: "plain", result: "cancel" }, { label: "Back", kind: "plain", result: "back" }, { label: "Next", kind: "primary", result: "next", enabled: ok }],
        onEnter: () => ok() ? "next" : null
    });
    input.addEventListener("input", () => handle.refresh());
    const result = await handle.result;
    return { action: result === "next" ? "next" : result === "back" ? "back" : "cancel", token: input.value.trim(), remember: box.checked };
}

/** Page 3: the checks and the final button. */
async function pageCheck(provider: RepoProvider, token: string, repo: string): Promise<{ action: "connect" | "back" | "repo" | "cancel"; isPublic: boolean; branch: string }> {
    const list = el("ul", "esp-gs-check");
    list.setAttribute("aria-live", "polite");
    const wait = el("li", "wait", `Asking GitHub about ${repo}\u2026`);
    list.appendChild(wait);
    let outcome: CheckOutcome | null = null;
    const buttons: DialogButton[] = [
        { label: "Cancel", kind: "plain", result: "cancel" },
        { label: "Back", kind: "plain", result: "back" },
        { label: "Choose another repository", kind: "primary", result: "repo", initialFocus: true },
        { label: "Connect", kind: "primary", result: "connect", enabled: () => !!outcome && !outcome.blocked && !outcome.isPublic },
        { label: "Connect anyway", kind: "danger", result: "anyway", enabled: () => !!outcome && !outcome.blocked && outcome.isPublic }
    ];
    const handle = openDialog({ id: "esp-gs-connect", title: "Connect a repository (3/3)", body: [list], wide: true, buttons });
    const find = (result: string): HTMLElement | null => document.querySelector<HTMLElement>(`#esp-gs-connect [data-result="${result}"]`);
    find("connect")!.hidden = true;
    find("anyway")!.hidden = true;
    runChecks(provider, token, repo).then(o => {
        outcome = o;
        list.textContent = "";
        for (const l of o.lines) list.appendChild(el("li", l.cls, l.text));
        const ready = !o.blocked;
        find("repo")!.hidden = ready && !o.isPublic;                               // a normal private repository: no need to choose another
        find("connect")!.hidden = !(ready && !o.isPublic);
        find("anyway")!.hidden = !(ready && o.isPublic);
        handle.refresh();
        (ready && !o.isPublic ? find("connect") : find("repo"))?.focus();
    });
    const result = await handle.result;
    const done = outcome as CheckOutcome | null;
    if (result === "connect" || result === "anyway") return { action: "connect", isPublic: !!done && done.isPublic, branch: done ? done.branch : "" };
    return { action: result === "repo" ? "repo" : result === "back" ? "back" : "cancel", isPublic: false, branch: "" };
}
