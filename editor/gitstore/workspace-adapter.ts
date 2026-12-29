// workspace-adapter.ts - the ONLY file that touches PXT's project store (`window.E.workspace`).
//
// `window.E` is an undocumented debug hook of the pinned pxt-core 13.3.3, so everything that needs it is behind the small
// interface `WorkspacePort`; service.ts only knows that interface (and is tested with a fake). Facts measured in the spike
// (tasks/222-espblocks-git-storage/spike.md):
//   - installAsync always creates a NEW header id (a given id is ignored); the id is in the returned header;
//   - forceSaveAsync replaces the whole file map; getTextAsync returns the LIVE object, so every result is COPIED here;
//   - the board is not part of a project: it is the global pxt.hwVariant;
//   - the editor keeps its own copy of every project it has opened in this session and saves that STALE copy over a forceSave
//     within seconds (measured: the replaced file was back to its old content after 4 s, also on the home page). So a replace
//     leaves any open project first, force-saves, then loads the header into the editor once (so the editor holds the NEW text)
//     and returns to the home page; the board that the load selects is put back.
// `selfCheck` verifies that every function used here exists; when it does not, the storage feature switches itself off.

/** A local project as far as the storage feature cares. */
export interface LocalProject {
    id: string;
    name: string;
    /** PXT's modification time (seconds); it changes on every save, also when no file changed. */
    time: number;
    editor: string;
}

/** A project read from the store: a private copy of the files. */
export interface ProjectData {
    name: string;
    editor: string;
    files: { [name: string]: string };
}

/** What the service needs from the local project store. */
export interface WorkspacePort {
    /** null when everything needed exists, else a plain-English reason why the feature is off. */
    selfCheck(): string | null;
    list(): LocalProject[];
    /** Reads (a copy of) the project; a project open in the editor is saved first. null when it does not exist. */
    read(id: string): Promise<ProjectData | null>;
    /** Installs a new project and returns its new id. */
    install(name: string, editor: string, files: { [name: string]: string }): Promise<string>;
    /** Replaces name and files of an existing project; leaves the editor first when the project is open there. */
    replace(id: string, name: string, files: { [name: string]: string }): Promise<void>;
    /** The board id (`iotbit` ...) selected now. */
    board(): string;
    /** Selects a board (global side effect). */
    setBoard(board: string): void;
    /** Opens the project in the editor. */
    open(id: string): Promise<void>;
}

/** The part of PXT's project view used here. */
export interface ProjectViewPort {
    state: { header?: { id: string } | null };
    saveProjectAsync(): Promise<void>;
    openHome(): void;
    openProjectByHeaderIdAsync(id: string): Promise<void>;
    loadHeaderAsync(header: unknown): Promise<void>;
}

/** Functions of the workspace module this file calls. */
const NEEDED = ["getHeaders", "getHeader", "getTextAsync", "installAsync", "forceSaveAsync"];

/** PXT's workspace module or null. */
function workspace(): any {
    const e = (window as any).E;
    return e && e.workspace ? e.workspace : null;
}

/** Waits (polling) until `test` is true; false after `ms`. */
async function waitFor(test: () => boolean, ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (!test()) {
        if (Date.now() > end) return false;
        await new Promise(r => setTimeout(r, 50));
    }
    return true;
}

/** The real implementation on top of window.E.workspace and PXT's project view. */
export class PxtWorkspace implements WorkspacePort {
    constructor(private view: ProjectViewPort) { }

    selfCheck(): string | null {
        const w = workspace();
        if (!w) return "The project store of the editor was not found.";
        const missing = NEEDED.filter(n => typeof w[n] !== "function");
        if (typeof pxt === "undefined" || typeof pxt.setHwVariant !== "function") missing.push("setHwVariant");
        return missing.length ? "This editor version does not provide what the storage needs (" + missing.join(", ") + ")." : null;
    }

    list(): LocalProject[] {
        const w = workspace();
        if (!w) return [];
        return (w.getHeaders() as any[]).filter(h => !h.isDeleted && !h.githubId)
            .map(h => ({ id: String(h.id), name: String(h.name || ""), time: Number(h.modificationTime) || 0, editor: h.editor === "tsprj" ? "tsprj" : "blocksprj" }));
    }

    async read(id: string): Promise<ProjectData | null> {
        const w = workspace();
        const header = w.getHeader(id);
        if (!header || header.isDeleted) return null;
        if (this.view.state.header && this.view.state.header.id === id) await this.view.saveProjectAsync();   // unsaved edits first
        const live = await w.getTextAsync(id);
        if (!live) return null;
        const files: { [name: string]: string } = {};
        for (const name of Object.keys(live)) if (typeof live[name] === "string") files[name] = live[name];    // copy: the result is the live object
        return { name: String(header.name || ""), editor: header.editor === "tsprj" ? "tsprj" : "blocksprj", files };
    }

    async install(name: string, editor: string, files: { [name: string]: string }): Promise<string> {
        const w = workspace();
        const target = pxt.appTarget;
        const header = await w.installAsync({
            target: target.id, targetVersion: target.versions && target.versions.target, editor, name, meta: {}, pubId: "", pubCurrent: false
        }, { ...files });
        return String(header.id);
    }

    async replace(id: string, name: string, files: { [name: string]: string }): Promise<void> {
        const w = workspace();
        const header = w.getHeader(id);
        if (!header) throw new Error("The project no longer exists on this device.");
        await this.leaveEditor();
        const board = this.board();
        try {
            header.name = name;
            await w.forceSaveAsync(header, { ...files });
            await this.view.loadHeaderAsync(header);                       // the editor now holds the new text, not a stale copy
            if (!await waitFor(() => !!this.view.state.header && this.view.state.header.id === id, 20000)) throw new Error("The editor did not load the project.");
            await this.view.saveProjectAsync();
        } finally {
            if (this.view.state.header) await this.leaveEditor();
            if (board) this.setBoard(board);
        }
    }

    /** Saves and closes the project that is open in the editor (if any) and waits for the home page. */
    private async leaveEditor(): Promise<void> {
        if (!this.view.state.header) return;
        await this.view.saveProjectAsync();
        this.view.openHome();
        if (!await waitFor(() => !this.view.state.header, 20000)) throw new Error("The editor did not close the project.");
    }

    board(): string {
        return pxt.hwVariant || "";
    }

    setBoard(board: string): void {
        if (pxt.hwVariant !== board) pxt.setHwVariant(board);
    }

    async open(id: string): Promise<void> {
        await this.view.openProjectByHeaderIdAsync(id);
    }
}
