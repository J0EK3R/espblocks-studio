// layout.ts - how a project is laid out in the repository: folder names, the metadata file, path rules and size limits.
//
// Repository layout (all below the prefix `espblocks/`, nothing outside it is ever touched):
//   espblocks/espblocks.json                    marker of the folder
//   espblocks/README.md                         what the folder is
//   espblocks/<slug>-<id8>/espblocks-project.json   metadata (this file)
//   espblocks/<slug>-<id8>/<project files>      exactly the files PXT holds, byte-exact
//
// Everything that comes FROM the repository is untrusted: `checkRemoteFiles` is the gate every downloaded folder passes.
// Pure module (no DOM, no network).

/** The only top-level folder of the repository this application reads or writes. */
export const PREFIX = "espblocks/";
/** Name of the marker file directly below the prefix. */
export const MARKER_NAME = "espblocks.json";
/** Name of the generated readme directly below the prefix. */
export const README_NAME = "README.md";
/** Name of the metadata file inside every project folder. */
export const PROJECT_FILE = "espblocks-project.json";
/** The boards a project can be made for (the global `pxt.hwVariant` ids without `hw---`). */
export const BOARDS = ["iotbit", "matrixbit", "webbitv2", "foxbit"];

/** Our own limits (ESP projects are some kilobytes). */
export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_PROJECT_BYTES = 5 * 1024 * 1024;
export const MAX_FILES = 200;
const MAX_NAME_LENGTH = 100;
/** Longest metadata file that is read at all (the real one is about 150 bytes). */
export const MAX_META_BYTES = 16 * 1024;
/** Longest project name that is shown or stored (longer ones are cut). */
export const MAX_DISPLAY_NAME = 80;

/** The metadata stored next to the project files. */
export interface ProjectMeta {
    format: number;
    id: string;
    name: string;
    board: string;
    target: string;
    editor: string;
}

/** The metadata format this version of the studio writes and understands. */
export const FORMAT = 1;

/** Replacements for letters that Unicode normalisation alone would drop. */
const TRANSLITERATE: { [c: string]: string } = { "\u00e4": "ae", "\u00f6": "oe", "\u00fc": "ue", "\u00df": "ss", "\u00e6": "ae", "\u00f8": "o", "\u00e5": "a", "\u0142": "l" };

/** Lower-case ASCII slug of a name: `[a-z0-9-]`, collapsed, at most 40 characters, "project" when nothing is left. */
export function slugOf(name: string): string {
    const lower = name.toLowerCase().replace(/[\u00e4\u00f6\u00fc\u00df\u00e6\u00f8\u00e5\u0142]/g, c => TRANSLITERATE[c]);
    const plain = lower.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");     // accents dropped, base letter kept
    const slug = plain.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "");
    return slug || "project";
}

/** A new random id (UUID v4) for a project in the repository. */
export function newRepoId(): string {
    return crypto.randomUUID();
}

/** True for a UUID in the form `crypto.randomUUID` makes. */
export function isUuid(text: unknown): text is string {
    return typeof text === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(text);
}

/** The folder name of a project: slug of the name at creation + the first 8 hex characters of the repository id. */
export function folderName(name: string, repoId: string): string {
    return `${slugOf(name)}-${repoId.replace(/-/g, "").slice(0, 8)}`;
}

/** Cuts a name from outside to a displayable one: no control characters, at most MAX_DISPLAY_NAME characters. */
export function cleanName(name: unknown): string {
    return String(name ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_DISPLAY_NAME);
}

/** The metadata file text: fixed key order, 2-space indent, trailing newline (equal content gives equal bytes). */
export function serializeMeta(meta: ProjectMeta): string {
    const ordered = { format: meta.format, id: meta.id, name: meta.name, board: meta.board, target: meta.target, editor: meta.editor };
    return JSON.stringify(ordered, null, 2) + "\n";
}

/** Result of reading a metadata file. */
export interface MetaResult {
    ok: boolean;
    meta?: ProjectMeta;
    reason?: string;
    newer?: boolean;
}

/** Reads and validates a metadata file text. A higher `format` is reported as `newer`, anything else wrong as damaged. */
export function parseMeta(text: string): MetaResult {
    let raw: any;
    try { raw = JSON.parse(text); } catch (e) { return { ok: false, reason: "The project description is damaged." }; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "The project description is damaged." };
    if (typeof raw.format === "number" && raw.format > FORMAT) return { ok: false, reason: "Needs a newer version of the studio.", newer: true };
    if (raw.format !== FORMAT) return { ok: false, reason: "The project description is damaged." };
    if (!isUuid(raw.id)) return { ok: false, reason: "The project has no valid id." };
    const board = BOARDS.includes(raw.board) ? raw.board : "";
    const editor = raw.editor === "tsprj" ? "tsprj" : "blocksprj";
    return { ok: true, meta: { format: FORMAT, id: raw.id, name: cleanName(raw.name), board, target: "espblocks", editor } };
}

/** True when `segment` is an acceptable file or folder name inside a project. */
function goodSegment(segment: string): boolean {
    return /^[A-Za-z0-9._{}-]+$/.test(segment) && segment !== "." && segment !== ".." && segment.length <= MAX_NAME_LENGTH && segment.toLowerCase() !== ".git";
}

/** The rule for a file path inside a project (relative, `/` separated, depth at most 2, safe characters). Returns a reason or null. */
export function badProjectPath(path: string): string | null {
    if (!path) return "empty file name";
    if (path.length > 2 * MAX_NAME_LENGTH + 1) return "file name too long";
    const parts = path.split("/");
    if (parts.length > 2) return "folder nested too deep";
    if (!parts.every(goodSegment)) return "unsupported characters in a file name";
    return null;
}

/** True when `text` contains a NUL character (a binary file). */
function looksBinary(text: string): boolean {
    return text.indexOf("\u0000") >= 0;
}

/** Number of UTF-8 bytes of a string. */
function byteLength(text: string): number {
    return new TextEncoder().encode(text).length;
}

/** Checks a local project before upload: names, size, text only. Returns a plain-English problem or null. */
export function checkLocalFiles(files: { [name: string]: string }): string | null {
    const names = Object.keys(files);
    if (names.length > MAX_FILES) return `The project has more than ${MAX_FILES} files.`;
    let total = 0;
    for (const name of names) {
        const bad = badProjectPath(name);
        if (bad) return `The file "${name.slice(0, 60)}" cannot be stored: ${bad}.`;
        if (name === PROJECT_FILE) return `The file name ${PROJECT_FILE} is reserved for the repository.`;
        if (typeof files[name] !== "string" || looksBinary(files[name])) return `The file "${name}" is not a text file.`;
        const n = byteLength(files[name]);
        if (n > MAX_FILE_BYTES) return `The file "${name}" is larger than 1 MB.`;
        total += n;
    }
    return total > MAX_PROJECT_BYTES ? "The project is larger than 5 MB." : null;
}

/**
 * The files of a project as they are compared and stored. PXT adds a `preferredEditor` key to pxt.json when a project is opened
 * (a display preference, not content), which would show every opened project as "changed"; it is left out here (and again, in
 * sanitize.ts, when a project comes from a repository). pxt.json is only rewritten when the key is there, in PXT's own format
 * (4 spaces, trailing newline), so every other file and every untouched pxt.json stays byte-exact.
 */
export function canonicalFiles(files: { [name: string]: string }): { [name: string]: string } {
    const text = files["pxt.json"];
    if (typeof text !== "string" || text.indexOf("preferredEditor") < 0) return files;
    try {
        const cfg = JSON.parse(text);
        if (!cfg || typeof cfg !== "object" || !("preferredEditor" in cfg)) return files;
        delete cfg.preferredEditor;
        return { ...files, "pxt.json": JSON.stringify(cfg, null, 4) + "\n" };
    } catch (e) { return files; }
}

/** One entry of a remote project folder as the listing reports it (path relative to the project folder). */
export interface RemoteEntry {
    path: string;
    mode: string;
    type: string;
    /** Size in bytes as the tree listing reports it. */
    size?: number;
}

/**
 * Checks the entries of ONE remote project folder (untrusted). Returns a reason when the project must not be installed,
 * null when every entry is a plain file with a safe name.
 */
export function checkRemoteFiles(entries: RemoteEntry[]): string | null {
    const files = entries.filter(e => e.type !== "tree");
    if (files.length > MAX_FILES) return "Too many files.";
    let total = 0;
    for (const e of entries) {
        if (e.type === "blob" && typeof e.size === "number") {
            if (e.size > MAX_FILE_BYTES) return "A file is larger than 1 MB.";
            total += e.size;
        }
    }
    if (total > MAX_PROJECT_BYTES) return "The project is larger than 5 MB.";
    for (const e of entries) {
        if (e.type === "tree") { if (badProjectPath(e.path)) return "Unsupported folder name."; continue; }
        if (e.type !== "blob" || (e.mode !== "100644" && e.mode !== "100755")) return "Contains a link or a submodule.";
        const bad = badProjectPath(e.path);
        if (bad) return "Unsupported content: " + bad + ".";
    }
    return files.some(e => e.path === PROJECT_FILE) ? null : "The project description is missing.";
}

/** The text files of a project plus the generated metadata, keyed by path inside the project folder. */
export function projectEntries(files: { [name: string]: string }, meta: ProjectMeta): { [path: string]: string } {
    return { ...files, [PROJECT_FILE]: serializeMeta(meta) };
}

/** Metadata for a project that is uploaded for the first time or updated. */
export function makeMeta(repoId: string, name: string, board: string, editor: string): ProjectMeta {
    return { format: FORMAT, id: repoId, name: cleanName(name), board: BOARDS.includes(board) ? board : "iotbit", target: "espblocks", editor: editor === "tsprj" ? "tsprj" : "blocksprj" };
}

/** The README of the `espblocks/` folder, written once. */
export const README_TEXT = "# ESPBlocks projects\n\nThis folder is managed by ESPBlocks Studio. Every sub-folder is one project.\n" +
    "Other folders of this repository are not touched by the studio.\n\nDo not put secrets here: project files can contain WiFi names and passwords.\n";

/** The marker file text. */
export const MARKER_TEXT = JSON.stringify({ format: 1, app: "espblocks-studio" }, null, 2) + "\n";
