// espnow.test.js - Playwright test of the ESP-NOW (radio stick) upload in the built editor.
//
// navigator.serial is replaced by a fake port wired to test/webserial/enow_sim.py: the REAL stick code
// (runtime/espbits/_bridge.py) plus a REAL simulated target board on a fake air. Needs `npm run build` first.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright-core");
const { serve } = require("../../scripts/serve-static");
const { EnowSim, PROFILE, tmpFlash } = require("../webserial/enow_sim");

const ROOT = path.resolve(__dirname, "../..");
const PROGRAM = 'basic.showString("Hi")\n';
const IGNORED = [/Permissions policy violation: unload/];

let server, baseUrl, browser;
const sims = [];
test.before(async () => {
    server = await serve(path.join(ROOT, "built/packaged"), 0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
});
test.after(async () => { sims.forEach(s => s.dispose()); await browser.close(); server.close(); });

/** Page-side navigator.serial: the stick port; bytes travel through the functions exposed by openEditor(). */
const SERIAL_FAKE = () => {
    let controller;
    const port = {
        readable: null, writable: null,
        getInfo: () => ({ usbVendorId: 0x1a86, usbProductId: 0x7523 }),
        open() {
            this.readable = new ReadableStream({ start(c) { controller = c; } });
            this.writable = new WritableStream({ write(chunk) { return window.__serialWrite(Array.from(chunk)); } });
            return Promise.resolve();
        },
        close() { return Promise.resolve(); },
        setSignals() { return Promise.resolve(); }
    };
    window.__rxPush = bytes => controller && controller.enqueue(new Uint8Array(bytes));
    Object.defineProperty(navigator, "serial", { value: { getPorts: async () => window.__noStick ? [] : [port], requestPort: async () => port }, configurable: true });
};

/** Opens the editor with a profile (access code) and a simulated stick + boards. opts: profile, targets, noStick. */
async function openEditor(opts = {}) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.errors = [];
    page.on("console", m => { if (m.type() === "error" && !IGNORED.some(r => r.test(m.text()))) page.errors.push(m.text()); });
    page.on("pageerror", e => { if (!/reading 'config'/.test(e.message)) page.errors.push("pageerror: " + e.message); });
    const sim = await EnowSim.start(opts.targets);
    sims.push(sim);
    page.sim = sim;
    await page.exposeFunction("__serialWrite", bytes => new Promise(res => sim.proc.stdin.write(Buffer.from(bytes), res)));
    sim.proc.stdout.on("data", d => page.evaluate(b => window.__rxPush && window.__rxPush(b), Array.from(d)).catch(() => { }));
    const storage = { "espblocks.profile": JSON.stringify(opts.profile || PROFILE), "espblocks.connection": "espnow" };
    await page.addInitScript(`window.__noStick = ${!!opts.noStick};`);
    await page.addInitScript(SERIAL_FAKE);
    await page.addInitScript(`try { const s = ${JSON.stringify(storage)}; for (const k in s) localStorage.setItem(k, s[k]); } catch (e) {}`);
    await page.goto(baseUrl + "/index.html", { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    await page.locator(".newprojectcard").click();
    await page.waitForSelector("#editortools", { timeout: 20000 });
    await page.waitForTimeout(2500);
    await page.locator(".javascript-menuitem").first().click();
    await page.waitForFunction(() => window.monaco && monaco.editor.getModels().some(m => /main\.ts/.test(m.uri.toString())));
    await page.evaluate(c => monaco.editor.getModels().find(m => /main\.ts/.test(m.uri.toString())).setValue(c), PROGRAM);
    await page.waitForTimeout(4000);
    return page;
}

const notices = page => page.evaluate(() => window.__espNotices || []);
const waitNotice = (page, re) => page.waitForFunction(r => (window.__espNotices || []).some(n => new RegExp(r).test(n)), re.source, { timeout: 90000 });

test("radio download: program and runtime arrive on the board through the stick", { timeout: 240000 }, async () => {
    const flash = tmpFlash();
    const page = await openEditor({ targets: [{ mac: "a1b2c3d4e5f6", name: "ESPBlocks-1A2B", channel: 6, flash }] });
    await page.locator(".download-button").first().click();
    // a single reachable board is picked without a dialog; if the chooser shows, take the first entry
    await Promise.race([
        waitNotice(page, /uploaded over Radio/),
        page.waitForSelector("#esp-choose-list button, .esp-choose-entry", { timeout: 60000 }).then(b => b.click()).then(() => waitNotice(page, /uploaded over Radio/))
    ]);
    assert.match(fs.readFileSync(path.join(flash, "program.py"), "utf8"), /show_string\("Hi"\)/);
    assert.ok(fs.existsSync(path.join(flash, "lib/espbits/_enow.py")) && fs.existsSync(path.join(flash, "lib/espbits/VERSION")));
    assert.deepEqual(page.errors, []);
    await page.close();
});

test("wrong access code: the upload fails with a clear message and writes nothing", { timeout: 240000 }, async () => {
    const flash = tmpFlash();
    const page = await openEditor({
        profile: { salt: PROFILE.salt, code: "WRONGCODEWRONGCO" },
        targets: [{ mac: "a1b2c3d4e5f6", name: "ESPBlocks-1A2B", channel: 6, flash }]
    });
    await page.locator(".download-button").first().click();
    await waitNotice(page, /Upload failed|not available|No board/);
    assert.ok(!fs.existsSync(path.join(flash, "program.py")));
    await page.close();
});

test("no radio stick attached: Download explains it and does not crash", { timeout: 180000 }, async () => {
    const page = await openEditor({ noStick: true, targets: [{ mac: "a1b2c3d4e5f6", name: "ESPBlocks-1A2B", channel: 6, flash: tmpFlash() }] });
    await page.locator(".download-button").first().click();
    await waitNotice(page, /./);
    assert.match((await notices(page)).join("\n"), /stick|Radio|USB/i);
    await page.close();
});
