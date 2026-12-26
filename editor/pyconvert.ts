/// <reference path="../node_modules/pxt-core/localtypings/pxtarget.d.ts" />
/// <reference path="../node_modules/pxt-core/built/pxtcompiler.d.ts" />
/// <reference path="../node_modules/pxt-core/built/pxtlib.d.ts" />
// pyconvert.ts - converts the TypeScript of the current project to Python in the browser.
//
// The device program IS the Python text produced by PXT's own TypeScript -> Python
// converter (decision D1 in docs/architecture.md). The editor's compiler runs in a web
// worker; we start our own compile request there with an in-memory copy of the project.
// scripts/pxtc-node.js is the Node twin of this file and is what the conformance tests use.

/** In-memory pxt.Host: the project is `main.ts`, all libraries come from the target bundle. */
class MemoryHost implements pxt.Host {
    constructor(private files: { [name: string]: string }, private deps: { [name: string]: string }) { }

    readFile(pkg: pxt.Package, filename: string): string {
        if (pkg.id === "this") {
            if (filename === pxt.CONFIG_NAME) {
                return JSON.stringify({
                    name: "program", description: "", public: true,
                    dependencies: this.deps, files: Object.keys(this.files)
                });
            }
            return this.files[filename] ?? null;
        }
        const bundled = pxt.appTarget.bundledpkgs[pkg.id];
        return bundled ? bundled[filename] ?? null : null;
    }
    writeFile(): void { }
    downloadPackageAsync(): Promise<void> { return Promise.resolve(); }
    getHexInfoAsync(): Promise<pxtc.HexInfo> { return Promise.resolve(null); }
    cacheStoreAsync(): Promise<void> { return Promise.resolve(); }
    cacheGetAsync(): Promise<string> { return Promise.resolve(null); }
}

/** Names of the bundled libraries every project depends on. */
export function defaultDependencies(): { [name: string]: string } {
    const deps: { [name: string]: string } = {};
    for (const id of Object.keys(pxt.appTarget.bundledpkgs)) {
        if (/^(hw$|hw---|blocksprj$|tsprj$)/.test(id)) continue;
        deps[id] = "*";
    }
    return deps;
}

/** Result of the conversion. */
export interface PyResult {
    python?: string;
    errors: string[];
}

/** Converts TypeScript source to Python text. */
export async function tsToPython(typescript: string): Promise<PyResult> {
    const host = new MemoryHost({ "main.ts": typescript }, defaultDependencies());
    const pkg = new pxt.MainPackage(host);
    await pkg.installAllAsync();
    const target = pkg.getTargetOptions();
    target.isNative = false;
    const opts = await pkg.getCompileOptionsAsync(target);
    opts.ast = true;
    for (const f of pkg.getFiles()) opts.fileSystem[f] = pkg.readFile(f);
    const worker = pxt.worker.getWorker(pxt.webConfig.workerjs);
    await worker.opAsync("compile", { options: opts });          // type check first
    const res = await worker.opAsync("pydecompile", { options: opts, fileName: "main.ts" });
    const errors = (res.diagnostics || []).map((d: pxtc.KsDiagnostic) => pxtc.getDiagnosticString(d));
    const python = res.outfiles && res.outfiles["main.py"];
    return { python: res.success ? python : undefined, errors };
}
