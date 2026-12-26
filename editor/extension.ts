/// <reference path="../node_modules/pxt-core/localtypings/pxtarget.d.ts" />
/// <reference path="../node_modules/pxt-core/built/pxtcompiler.d.ts" />
/// <reference path="../node_modules/pxt-core/built/pxtlib.d.ts" />
/// <reference path="../node_modules/pxt-core/localtypings/pxteditor.d.ts" />
pxt.editor.initExtensionsAsync = function (opts: pxt.editor.ExtensionOptions): Promise<pxt.editor.ExtensionResult> {
    (window as any).__espOpts = opts;
    return Promise.resolve({
        onDownloadButtonClick: async () => { console.log("DOWNLOAD CLICKED"); },
        deployAsync: async (r: pxtc.CompileResult) => {
            (window as any).__espDeploy = r;
            console.log("DEPLOY", Object.keys(r), Object.keys(r.outfiles || {}));
        }
    });
};
