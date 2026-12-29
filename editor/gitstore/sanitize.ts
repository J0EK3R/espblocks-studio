// sanitize.ts - makes the content of a downloaded project safe before it is installed.
//
// A repository is untrusted: a project could name a `github:...` extension (code PXT would load and run in the editor) or
// carry odd keys in its pxt.json. Only the libraries of this studio are accepted as dependencies; everything else is removed
// and reported. When nothing has to change, the file is kept byte-exact.
// Pure module.

import { LIBRARY_NAMES } from "./libs.generated";

/** Keys of pxt.json that are never installed from a repository. */
const IGNORED_KEYS = ["testDependencies", "fileDependencies", "additionalFilePath", "public", "preferredEditor"];

/** Result of sanitising a downloaded project. */
export interface Sanitized {
    files: { [name: string]: string };
    /** Dependency names that were left out. */
    dropped: string[];
    /** Set when the project cannot be installed at all. */
    error?: string;
    /** Names of files PXT ignores but a browser could run (`.js`, `.html`): reported, not removed. */
    warnings: string[];
}

/** True for the name of a library that ships with this studio. */
export function allowedLibrary(name: string): boolean {
    return LIBRARY_NAMES.indexOf(name) >= 0;
}

/** Sanitises the file map of a downloaded project (the input is not changed). */
export function sanitizeProject(input: { [name: string]: string }): Sanitized {
    const files = { ...input };
    const warnings = Object.keys(files).filter(n => /\.(js|html?)$/i.test(n));
    const text = files["pxt.json"];
    if (typeof text !== "string") return { files, dropped: [], error: "The project has no pxt.json.", warnings };
    let cfg: any;
    try { cfg = JSON.parse(text); } catch (e) { return { files, dropped: [], error: "pxt.json is not valid JSON.", warnings }; }
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return { files, dropped: [], error: "pxt.json is not valid.", warnings };
    const dropped: string[] = [];
    let changed = false;
    const deps = cfg.dependencies && typeof cfg.dependencies === "object" && !Array.isArray(cfg.dependencies) ? cfg.dependencies : {};
    const clean: { [k: string]: string } = {};
    for (const name of Object.keys(deps)) {
        if (!allowedLibrary(name)) { dropped.push(name + (typeof deps[name] === "string" ? ": " + String(deps[name]).slice(0, 60) : "")); changed = true; continue; }
        clean[name] = "*";
        if (deps[name] !== "*") changed = true;
    }
    if (cfg.dependencies === undefined || JSON.stringify(cfg.dependencies) !== JSON.stringify(clean)) changed = true;
    cfg.dependencies = clean;
    for (const key of IGNORED_KEYS) if (key in cfg) { delete cfg[key]; changed = true; }
    if (changed) files["pxt.json"] = JSON.stringify(cfg, null, 4) + "\n";
    return { files, dropped, warnings };
}
