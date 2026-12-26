// e2e.test.js - Playwright (Chromium) tests of the built static site.
//
// Covers: site loads without console errors or external requests, home page, toolbox
// categories, Blocks/JavaScript/Python tabs, simulator output, Download -> Web Serial upload
// (against a REAL MicroPython raw REPL behind a fake navigator.serial) and the ZIP fallback
// when Web Serial is missing. Needs `npm run build` first (serves built/packaged).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { chromium } = require("playwright-core");
const { serve } = require("../../scripts/serve-static");

const ROOT = path.resolve(__dirname, "../..");
const MICROPYTHON = process.env.MICROPYTHON || path.join(os.homedir(), "tools/micropython-v1.29.0/bin/micropython");
const PROGRAM = 'basic.showString("Hi")\nled.showColor(Colors.Red)\n';

/** Chromium prints this for PXT's legacy unload handler; it is not an application error. */
const IGNORED_ERRORS = [/Permissions policy violation: unload/];

/**
 * PXT internals sporadically throw this while a freshly created project is still loading (a start-up race
 * inside pxt-core, not in our code; it made the "extensions" test fail about one run in three).
 */
const IGNORED_PAGE_ERRORS = [/Cannot read properties of null \(reading 'config'\)/];

let server, baseUrl, browser;

test.before(async () => {
    server = await serve(path.join(ROOT, "built/packaged"), 0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
});
test.after(async () => {
    await browser.close();
    server.close();
});

/** Opens a page that records console errors and every request leaving the local server. */
async function openPage(initScript) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
    page.errors = [];
    page.external = [];
    page.on("console", m => { if (m.type() === "error" && !IGNORED_ERRORS.some(r => r.test(m.text()))) page.errors.push(m.text()); });
    page.on("pageerror", e => { if (!IGNORED_PAGE_ERRORS.some(r => r.test(e.message))) page.errors.push("pageerror: " + e.message); });
    page.on("request", r => { if (!r.url().startsWith(baseUrl) && !r.url().startsWith("blob:") && !r.url().startsWith("data:")) page.external.push(r.url()); });
    if (initScript) await page.addInitScript(initScript);
    await page.goto(baseUrl + "/index.html", { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });   // home page rendered
    return page;
}

/** Creates a new project from the home page. */
async function newProject(page) {
    await page.locator(".newprojectcard").click();
    await page.waitForSelector("#editortools", { timeout: 20000 });
    await page.waitForTimeout(2500);
}

/** Switches to the JavaScript tab and replaces main.ts. */
async function setJavaScript(page, code) {
    await page.locator(".javascript-menuitem").first().click();
    await page.waitForFunction(() => window.monaco && monaco.editor.getModels().some(m => /main\.ts/.test(m.uri.toString())));
    await page.evaluate(c => monaco.editor.getModels().find(m => /main\.ts/.test(m.uri.toString())).setValue(c), code);
    await page.waitForTimeout(4000);
}

test("home page: own branding, My Projects, no errors, no external requests", async () => {
    const page = await openPage();
    assert.equal(await page.title(), "ESPBlocks Studio");
    assert.ok(await page.getByText("My Projects").first().isVisible());
    const html = await page.content();
    assert.doesNotMatch(html, /makecode\.com|microsoft\.com|micro:bit|visualstudio\.com/i);
    assert.deepEqual(page.errors, []);
    assert.deepEqual(page.external, []);
    await page.close();
});

test("editor: toolbox categories and Blocks/JavaScript/Python tabs", async () => {
    const page = await openPage();
    await newProject(page);
    const toolbox = await page.locator(".blocklyTreeLabel").allTextContents();
    for (const cat of ["Basic", "Input", "Music", "LED", "OLED", "Loops", "Logic", "Variables", "Math", "Advanced"]) {
        assert.ok(toolbox.includes(cat), `missing category ${cat} in ${toolbox}`);
    }
    await page.locator('.blocklyTreeRow[data-ns="advancedcollapsed"]').click();
    await page.waitForTimeout(500);
    const more = await page.locator(".blocklyTreeLabel").allTextContents();
    assert.ok(more.includes("Extensions"), "Extensions category missing: " + more);
    assert.ok(await page.locator(".blocks-menuitem").first().isVisible());
    assert.ok(await page.locator(".javascript-menuitem").first().isVisible());

    await setJavaScript(page, PROGRAM);
    await page.locator("#editortoggle .dropdown").click();
    await page.locator(".python-menuitem").first().click();
    await page.waitForFunction(() => monaco.editor.getModels().some(m => /main\.py/.test(m.uri.toString()) && /show_string/.test(m.getValue())), null, { timeout: 15000 });
    const py = await page.evaluate(() => monaco.editor.getModels().find(m => /main\.py/.test(m.uri.toString())).getValue());
    assert.match(py, /basic\.show_string\("Hi"\)/);
    assert.match(py, /led\.show_color\(Colors\.RED\)/);
    assert.deepEqual(page.errors, []);
    assert.deepEqual(page.external, []);
    await page.close();
});

test("extensions: Super:bit, NeoPixel and MQTT can be added from the Extensions dialog", { timeout: 240000 }, async () => {
    const page = await openPage();
    await newProject(page);
    for (const [card, category] of [["superbit", "Super:bit"], ["neopixel", "NeoPixel"], ["iot", "WiFi"]]) {
        await page.locator('.blocklyTreeRow[data-ns="advancedcollapsed"]').click().catch(() => { });
        await page.locator('.blocklyTreeRow[data-ns="addpackage"]').click();
        await page.locator(".common-extension-card").filter({ hasText: card }).first().click();
        await page.waitForSelector("#editortools", { timeout: 30000 });
        await page.waitForTimeout(2500);
        const labels = await page.locator(".blocklyTreeLabel").allTextContents();
        assert.ok(labels.includes(category), `category ${category} missing after adding ${card}: ${labels}`);
    }
    const labels = await page.locator(".blocklyTreeLabel").allTextContents();
    assert.ok(labels.includes("MQTT") && labels.includes("Pins"), "MQTT / Pins categories missing: " + labels);
    assert.deepEqual(page.errors, []);
    await page.close();
});

/**
 * One attempt: edit the program and wait for the simulator to produce a trace. Returns the trace,
 * or null when the simulator is stuck in "Starting" (a sporadic PXT start-up race, see dev notes).
 */
async function simulatorAttempt() {
    const page = await openPage();
    try {
        await newProject(page);
        // editing while the first simulator start is still in flight can wedge it in "Starting"
        await page.waitForFunction(() => ![...document.querySelectorAll(".play-button")].some(e => /Starting/.test(e.title)), null, { timeout: 20000 }).catch(() => {});
        await setJavaScript(page, PROGRAM);
        const readTrace = () => page.evaluate(() => {
            const f = [...document.querySelectorAll("iframe")].find(i => /simulator/.test(i.src));
            return f && f.contentWindow.__espTrace && f.contentWindow.__espTrace.length ? f.contentWindow.__espTrace : null;
        });
        // the simulator restarts by itself after an edit; whenever it settles idle, press play
        const deadline = Date.now() + 25000;
        let trace = null;
        while (!(trace = await readTrace()) && Date.now() < deadline) {
            if (await page.locator('.play-button[title="Start the simulator"]').count()) {
                await page.locator(".play-button").first().click({ force: true });
            }
            await page.waitForTimeout(1000);
        }
        return trace;
    } finally {
        await page.close();
    }
}

test("simulator: runs the program and shows the text on the OLED model", { timeout: 240000 }, async () => {
    let trace = null;
    for (let attempt = 0; attempt < 3 && !trace; attempt++) trace = await simulatorAttempt();
    assert.ok(trace, "simulator produced a trace");
    assert.deepEqual(trace.slice(0, 2), [["oled.clear"], ["oled.text", 0, 0, "Hi"]]);
    assert.deepEqual(trace.find(e => e[0] === "led.set"), ["led.set", 0, 0xFF0000]);
});

/**
 * Init script: a fake navigator.serial whose port forwards bytes to Node (exposed functions
 * __serialWrite) and receives bytes through window.__rxPush.
 */
const FAKE_SERIAL = () => {
    let controller;
    const port = {
        readable: null, writable: null,
        open() {
            this.readable = new ReadableStream({ start(c) { controller = c; } });
            this.writable = new WritableStream({ write(chunk) { return window.__serialWrite(Array.from(chunk)); } });
            return Promise.resolve();
        },
        close() { return Promise.resolve(); },
        setSignals() { return Promise.resolve(); }
    };
    window.__rxPush = bytes => controller && controller.enqueue(new Uint8Array(bytes));
    window.__espUploadRoot = window.__uploadRoot;
    Object.defineProperty(navigator, "serial", {
        value: { getPorts: async () => [port], requestPort: async () => port }, configurable: true
    });
};

test("download: uploads runtime + program through Web Serial to a real MicroPython REPL", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-board-"));
    const proc = spawn(MICROPYTHON, ["-i"], { cwd: root });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.errors = [];
    page.on("console", m => { if (m.type() === "error" && !IGNORED_ERRORS.some(r => r.test(m.text()))) page.errors.push(m.text()); });
    await page.exposeFunction("__serialWrite", bytes => { proc.stdin.write(Buffer.from(bytes)); });
    proc.stdout.on("data", d => page.evaluate(b => window.__rxPush && window.__rxPush(b), Array.from(d)).catch(() => { }));
    await page.addInitScript(`window.__uploadRoot = ${JSON.stringify(root)};`);
    await page.addInitScript(FAKE_SERIAL);
    await page.goto(baseUrl + "/index.html", { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    await newProject(page);
    await setJavaScript(page, PROGRAM);

    await page.locator(".download-button").first().click();
    await page.waitForFunction(() => /Board console \(running\)/.test((document.querySelector("#esp-console") || {}).textContent || ""), null, { timeout: 60000 });

    const program = fs.readFileSync(path.join(root, "program.py"), "utf8");
    assert.match(program, /^from espbits\.api import \*\nuse_board\("iotbit"\)\n/);
    assert.match(program, /basic\.show_string\("Hi"\)/);
    assert.equal(fs.readFileSync(path.join(root, "main.py"), "utf8"), "import espbits.boot as boot\nboot.run()\n");
    assert.ok(fs.existsSync(path.join(root, "lib/espbits/boot.py")));
    assert.ok(fs.existsSync(path.join(root, "lib/espbits/VERSION")));
    const consoleText = await page.locator("#esp-console-output").textContent();
    assert.match(consoleText, /--- upload ---/);
    assert.deepEqual(page.errors, []);
    proc.kill();
    await page.close();
});

test("download without Web Serial: offers a ZIP with program and runtime", async () => {
    const page = await openPage(() => { Object.defineProperty(navigator, "serial", { value: undefined, configurable: true }); });
    await newProject(page);
    await setJavaScript(page, PROGRAM);
    const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 30000 }),
        page.locator(".download-button").first().click()
    ]);
    const file = path.join(os.tmpdir(), "espblocks-e2e-" + Date.now() + ".zip");
    await download.saveAs(file);
    const { execFileSync } = require("child_process");
    const names = execFileSync("python3", ["-I", "-c",
        "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print('\\n'.join(z.namelist())); print(z.read('program.py').decode())", file]).toString();
    assert.match(names, /lib\/espbits\/boot\.py/);
    assert.match(names, /README\.txt/);
    assert.match(names, /basic\.show_string\("Hi"\)/);
    await page.close();
});
