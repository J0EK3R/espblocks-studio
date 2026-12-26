// run.test.js - conformance suite: the SAME TypeScript program runs
//   (a) as PXT-generated Python on the MicroPython unix port with fake hardware, and
//   (b) as compiled JavaScript in the simulator (headless Chromium),
// and both hardware traces must equal the checked-in expectation (<name>.expected.json).
// Set UPDATE=1 to (re)write the expectations from the Python run - review them by hand.
// Needs `npm run build` first (the simulator is served from built/packaged).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright-core");
const { tsToPy, compileJs, setBoard } = require("../../scripts/pxtc-node");
const { serve } = require("../../scripts/serve-static");

const ROOT = path.resolve(__dirname, "../..");
const PROGRAMS = path.join(__dirname, "programs");
const MICROPYTHON = process.env.MICROPYTHON || path.join(os.homedir(), "tools/micropython-v1.29.0/bin/micropython");
const names = fs.readdirSync(PROGRAMS).filter(f => f.endsWith(".ts")).map(f => f.slice(0, -3)).sort();

/**
 * Optional per-program script: duration, timed input actions, comparison limits and "board"
 * (id of the board package, default iotbit). A program with a board runs with that board's
 * hw--- package in the simulator and with its pin table in the Python runtime.
 */
function loadScript(name) {
    const file = path.join(PROGRAMS, name + ".script.json");
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { duration: 300, actions: [] };
}

/** Runs generated Python on MicroPython with fake hardware; returns the trace. */
function pythonTrace(name, python, script) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conf-"));
    fs.writeFileSync(path.join(dir, "program.py"), python);
    fs.writeFileSync(path.join(dir, "script.json"), JSON.stringify(script.actions));
    const out = execFileSync(MICROPYTHON,
        [path.join(ROOT, "runtime/tests/conformance_run.py"), path.join(dir, "program.py"), String(script.duration), path.join(dir, "script.json"), script.board || "iotbit"],
        {
            env: { ...process.env, MICROPYPATH: ["runtime", "runtime/tests/fakes", "runtime/tests"].map(p => path.join(ROOT, p)).join(":") },
            cwd: ROOT, encoding: "utf8", timeout: 30000
        });
    const line = out.split("\n").find(l => l.startsWith("TRACE:"));
    assert.ok(line, "no trace printed:\n" + out);
    return JSON.parse(line.slice(6));
}

/** Runs compiled JS in the simulator page; returns the trace. */
async function simTrace(page, baseUrl, js, script) {
    await page.goto(baseUrl + "/simulator.html");
    await page.evaluate(({ code, actions }) => {
        window.postMessage({ type: "run", code, id: "conf", options: {}, mute: true, storedState: {}, srcLanguage: "ts" }, "*");
        const pads = { touch: true, untouch: false };
        for (const a of actions) {
            setTimeout(() => {
                const b = pxsim.board();
                if (a.do === "press" || a.do === "release") b.pressButton(a.arg, a.do === "press");
                else b.touchPad(a.arg, pads[a.do]);
            }, a.t + 150);   // the simulator needs ~150 ms to boot the program
        }
    }, { code: js, actions: script.actions });
    await page.waitForTimeout(script.duration + 400);
    return page.evaluate(() => window.__espTrace);
}

/** deepStrictEqual that prints compact JSON on failure (key order of objects is irrelevant). */
function same(actual, expected, message) {
    try {
        assert.deepStrictEqual(actual, expected);
    } catch (e) {
        assert.fail(`${message}\nactual:   ${JSON.stringify(actual)}\nexpected: ${JSON.stringify(expected)}`);
    }
}

/** Applies the per-kind limits of the script and, for parallel programs, groups by kind. */
function normalise(trace, script) {
    if (!script.perKind) return trace;
    const out = {};
    for (const e of trace) (out[e[0]] = out[e[0]] || []).push(e);
    for (const k of Object.keys(out)) out[k] = out[k].slice(0, script.perKind[k] ?? out[k].length);
    for (const k of Object.keys(script.perKind)) out[k] = out[k] || [];
    return Object.fromEntries(Object.entries(out).filter(([k]) => k in script.perKind));
}

test("conformance programs: Python on MicroPython and the simulator match the expectation", async t => {
    const server = await serve(path.join(ROOT, "built/packaged"), 0);
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch();
    try {
        for (const name of names) {
            await t.test(name, async () => {
                const src = fs.readFileSync(path.join(PROGRAMS, name + ".ts"), "utf8");
                const script = loadScript(name);
                setBoard(script.board || "iotbit");     // the "hw" dependency resolves to this board's package
                const py = await tsToPy(src);
                assert.ok(py.success, `ts2py failed: ${py.diagnostics}`);
                const js = await compileJs(src);
                assert.ok(js.success, `compile failed: ${js.diagnostics}`);

                const pyTrace = normalise(pythonTrace(name, py.py, script), script);
                const expFile = path.join(PROGRAMS, name + ".expected.json");
                if (process.env.UPDATE) fs.writeFileSync(expFile, JSON.stringify(pyTrace, null, 1) + "\n");
                const expected = JSON.parse(fs.readFileSync(expFile, "utf8"));
                same(pyTrace, expected, "python trace differs from expectation");

                const page = await browser.newPage();
                page.on("pageerror", e => assert.fail("simulator page error: " + e.message));
                const simT = normalise(await simTrace(page, baseUrl, js.js, script), script);
                await page.close();
                same(simT, expected, "simulator trace differs from expectation");
            });
        }
    } finally {
        await browser.close();
        server.close();
    }
});
