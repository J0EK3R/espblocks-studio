// pxtc-node.js - runs the PXT compiler service inside plain Node.js.
//
// The PXT CLI keeps its snippet compiler private, so this module re-creates
// the small part we need: load the built target bundle (built/target.json),
// compile a TypeScript main file against the bundled packages and convert
// TypeScript to Python (the "pydecompile" service operation) or to JS.
//
// Used by the conformance tests and by tooling scripts. Never used in the
// browser (the editor has its own in-browser compiler).
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

/**
 * Libraries every test program may use (the bundled non-hardware packages). "hw" is replaced by the
 * hardware package of the board chosen with setBoard() (default iotbit), like in the editor.
 */
const DEFAULT_DEPS = { core: "*", oled: "*", led: "*", pins: "*", superbit: "*", neopixel: "*", iot: "*", radio: "*", hw: "*" };

let initialised = false;

/**
 * Loads pxt-core's node bundle (which registers the globals `pxt`, `pxtc`,
 * `ts`) and installs the built target. Idempotent.
 */
function init() {
    if (initialised) return;
    // Requiring pxt.js only registers globals when it is not the main module.
    require(path.join(ROOT, "node_modules/pxt-core/built/pxt.js"));
    const target = JSON.parse(fs.readFileSync(path.join(ROOT, "built/target.json"), "utf8"));
    pxt.setAppTarget(target);
    pxt.setHwVariant("iotbit");
    initialised = true;
}

/**
 * Selects the board (id of a libs/hw---<id> package) the next compilations are made for.
 * @param {string} board e.g. "webbitv2"
 */
function setBoard(board) {
    init();
    pxt.setHwVariant(board);
}

/**
 * Minimal pxt.Host that serves "this" (the user project) from memory and
 * everything else from the bundled packages of the target.
 */
class MemoryHost {
    /** @param {Object<string,string>} files user project files */
    constructor(files) {
        this.files = files;
        this.deps = null;
        this.common = JSON.parse(fs.readFileSync(
            path.join(ROOT, "node_modules/pxt-core/built/pxt-common.json"), "utf8"));
    }
    readFile(module, filename) {
        if (module.id === "this") {
            if (filename === "pxt.json") {
                return JSON.stringify({
                    name: "program", description: "", public: true,
                    dependencies: this.deps || DEFAULT_DEPS,
                    files: Object.keys(this.files)
                });
            }
            return this.files[filename] ?? this.common[filename] ?? null;
        }
        const bundled = pxt.appTarget.bundledpkgs[module.id];
        return bundled ? bundled[filename] ?? null : null;
    }
    writeFile() { }
    downloadPackageAsync() { return Promise.resolve(); }
    getHexInfoAsync() { return Promise.resolve(null); }
    cacheStoreAsync() { return Promise.resolve(); }
    cacheGetAsync() { return Promise.resolve(null); }
}

/**
 * Builds compiler options for a project made of `files`.
 * @param {Object<string,string>} files e.g. {"main.ts": "..."}
 * @param {Object<string,string>} [deps] package dependencies (default core)
 */
async function getOptions(files, deps) {
    init();
    const host = new MemoryHost(files);
    host.deps = deps;
    const pkg = new pxt.MainPackage(host);
    await pkg.installAllAsync();
    const target = pkg.getTargetOptions();
    target.isNative = false;
    const opts = await pkg.getCompileOptionsAsync(target);
    opts.ast = true;
    opts.target.preferredEditor = pxt.JAVASCRIPT_PROJECT_NAME;
    for (const f of pkg.getFiles()) opts.fileSystem[f] = pkg.readFile(f);
    return opts;
}

/**
 * Compiles `main.ts` and returns { success, diagnostics, js }.
 * `js` is the simulator JavaScript (binary.js).
 */
async function compileJs(mainTs, deps) {
    const opts = await getOptions({ "main.ts": mainTs }, deps);
    const res = pxtc.service.performOperation("compile", { options: opts });
    return {
        success: res.success && !(res.diagnostics || []).length,
        diagnostics: (res.diagnostics || []).map(pxtc.getDiagnosticString),
        js: res.outfiles && res.outfiles["binary.js"]
    };
}

/**
 * Converts a TypeScript main file to Python using PXT's own converter.
 * Returns { success, diagnostics, py }.
 */
async function tsToPy(mainTs, deps) {
    const opts = await getOptions({ "main.ts": mainTs }, deps);
    // the decompiler needs a successful type check first
    pxtc.service.performOperation("compile", { options: opts });
    const res = pxtc.service.performOperation("pydecompile", { options: opts, fileName: "main.ts" });
    return {
        success: !!res.success,
        diagnostics: (res.diagnostics || []).map(pxtc.getDiagnosticString),
        py: res.outfiles && res.outfiles["main.py"]
    };
}

module.exports = { compileJs, tsToPy, setBoard };
