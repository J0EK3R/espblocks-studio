// ble.test.js - Playwright tests of the Bluetooth upload in the built editor.
//
// navigator.bluetooth is replaced by a page-side fake whose "board" is the REAL protocol session
// (runtime/espbits/_bleproto.py, test/webserial/ble_board_sim.py) running in a Node child process on a temp
// directory. The USB test uses the real MicroPython raw REPL like the other e2e tests. Needs `npm run build` first.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { chromium } = require("playwright-core");
const { serve } = require("../../scripts/serve-static");
const { clickHeader } = require("../helpers/header");
const { SimBoard } = require("../webserial/ble_sim");

const ROOT = path.resolve(__dirname, "../..");
const MICROPYTHON = process.env.MICROPYTHON || path.join(os.homedir(), "tools/micropython-v1.29.0/bin/micropython");
const PROGRAM = 'basic.showString("Hi")\n';
const IGNORED = [/Permissions policy violation: unload/];
const PIN = "123456";

let server, baseUrl, browser;
const boards = [];
test.before(async () => {
    server = await serve(path.join(ROOT, "built/packaged"), 0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
});
test.after(async () => { boards.forEach(b => b.kill()); await browser.close(); server.close(); });

/** Page-side fake of navigator.bluetooth; bytes travel through the functions exposed by openEditor(). */
const BT_FAKE = () => {
    const o = window.__btOpts || {};
    if (o.noBluetooth) { Object.defineProperty(navigator, "bluetooth", { value: undefined, configurable: true }); return; }
    const rx = [], disc = [];
    const gatt = {
        connected: false,
        async connect() { await window.__btConnect(); gatt.connected = true; return gatt; },
        disconnect() { gatt.connected = false; },
        async getPrimaryService() {
            return {
                async getCharacteristic(uuid) {
                    if (uuid.endsWith("0001-5b1e-4b6b-9a52-6573706c6f61")) return { async writeValueWithResponse(d) { await window.__btWrite(Array.from(new Uint8Array(d.buffer ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d))); } };
                    return { async startNotifications() { }, addEventListener(t, fn) { rx.length = 0; rx.push(fn); } };
                }
            };
        }
    };
    const device = { name: "ESPBlocks-1A2B", gatt, addEventListener(t, fn) { disc.push(fn); } };
    window.__btPush = bytes => { const u = new Uint8Array(bytes); rx.forEach(fn => fn({ target: { value: new DataView(u.buffer) } })); };
    window.__btGone = () => { gatt.connected = false; disc.forEach(fn => fn({})); };
    window.__btRequests = [];
    Object.defineProperty(navigator, "bluetooth", {
        value: {
            async requestDevice(options) {
                window.__btRequests.push(options);
                if (o.notFound) { const e = new Error("User cancelled the requestDevice() chooser."); e.name = "NotFoundError"; throw e; }
                return device;
            }
        }, configurable: true
    });
};

/** Page-side fake of navigator.serial (bytes to Node through __serialWrite). */
const SERIAL_FAKE = () => {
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
    Object.defineProperty(navigator, "serial", { value: { getPorts: async () => [port], requestPort: async () => port }, configurable: true });
};

/**
 * Opens the editor with a project. opts: storage (localStorage presets), bt (page options), serial (attach a real
 * MicroPython REPL on `usbRoot`), mutateWrite(n, bytes) fault injection, flash (board directory).
 */
async function openEditor(opts = {}) {
    const flash = opts.flash || fs.mkdtempSync(path.join(os.tmpdir(), "e2e-ble-"));
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.errors = [];
    page.flash = flash;
    page.sim = { board: null, writes: 0, starts: 0 };
    page.on("console", m => { if (m.type() === "error" && !IGNORED.some(r => r.test(m.text()))) page.errors.push(m.text()); });
    page.on("pageerror", e => { if (!/reading 'config'/.test(e.message)) page.errors.push("pageerror: " + e.message); });
    // the board behind the fake: started on connect, restarted (same flash) after a reset
    await page.exposeFunction("__btConnect", async () => {
        const s = page.sim;
        if (s.board && !s.board.exited) return;
        s.starts++;
        s.board = new SimBoard(flash, { salt: "0a0b", pin: PIN, board: opts.boardId || "iotbit" });
        boards.push(s.board);
        const mine = s.board;
        mine.onData = bytes => { page.evaluate(b => window.__btPush && window.__btPush(b), Array.from(bytes)).catch(() => { }); };
        mine.onExit = () => { page.evaluate(() => window.__btGone && window.__btGone()).catch(() => { }); };
    });
    await page.exposeFunction("__btWrite", async bytes => {
        const s = page.sim;
        const n = s.writes++;
        let data = Uint8Array.from(bytes);
        if (opts.mutateWrite) { const m = opts.mutateWrite(n, data, s); if (m === null) return; if (m) data = m; }
        await s.board.write(data);               // settles when the board answered the write (or fails when it died first)
    });
    let proc = null;
    if (opts.usbRoot) {
        proc = spawn(MICROPYTHON, ["-i"], { cwd: opts.usbRoot });
        page.proc = proc;
        await page.exposeFunction("__serialWrite", bytes => { proc.stdin.write(Buffer.from(bytes)); });
        proc.stdout.on("data", d => page.evaluate(b => window.__rxPush && window.__rxPush(b), Array.from(d)).catch(() => { }));
        await page.addInitScript(`window.__espUploadRoot = ${JSON.stringify(opts.usbRoot)};`);
        await page.addInitScript(SERIAL_FAKE);
    }
    await page.addInitScript(`window.__btOpts = ${JSON.stringify(opts.bt || {})};`);
    await page.addInitScript(BT_FAKE);
    await page.addInitScript(`try { const s = ${JSON.stringify(opts.storage || {})}; for (const k in s) localStorage.setItem(k, s[k]); } catch (e) {}`);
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

const consoleText = page => page.locator("#esp-console").textContent();
const notices = page => page.evaluate(() => window.__espNotices || []);
const waitNotice = (page, re) => page.waitForFunction(r => (window.__espNotices || []).some(n => new RegExp(r).test(n)), re.source, { timeout: 60000 });
const download = page => page.locator(".download-button").first().click();

test("bluetooth download: PIN from the saved setup, runtime + program arrive, board restarts, console reconnects", { timeout: 180000 }, async () => {
    const page = await openEditor({ storage: { "espblocks.ble.pending": PIN, "espblocks.connection": "ble" } });
    await download(page);
    await waitNotice(page, /uploaded over Bluetooth/);
    const flash = page.flash;
    assert.match(fs.readFileSync(path.join(flash, "program.py"), "utf8"), /show_string\("Hi"\)/);
    assert.equal(fs.readFileSync(path.join(flash, "main.py"), "utf8"), "import espbits.boot as boot\nboot.run()\n");
    assert.ok(fs.existsSync(path.join(flash, "lib/espbits/_ble.py")) && fs.existsSync(path.join(flash, "lib/espbits/VERSION")));
    assert.deepEqual(page.sim.board === null ? [] : (await page.evaluate(() => window.__btRequests.length)), 1);
    assert.equal(page.sim.starts, 2, "the board restarted after FINISH and the editor reconnected");
    assert.match(await consoleText(page), /Bluetooth: ESPBlocks-1A2B \(running\)/);
    // the PIN is now bound to the board name; the pending one is gone
    const saved = await page.evaluate(() => [localStorage.getItem("espblocks.ble.ESPBlocks-1A2B"), localStorage.getItem("espblocks.ble.pending")]);
    assert.deepEqual(saved, [PIN, null]);
    const req = await page.evaluate(() => window.__btRequests[0]);
    assert.deepEqual(req.filters, [{ namePrefix: "ESPBlocks-" }]);

    // second Download: no chooser, runtime skipped, program rewritten
    fs.writeFileSync(path.join(flash, "program.py"), "stale");
    await page.evaluate(() => { window.__espNotices = []; });
    await download(page);
    await waitNotice(page, /uploaded over Bluetooth/);
    assert.match(fs.readFileSync(path.join(flash, "program.py"), "utf8"), /show_string\("Hi"\)/);
    assert.match(await consoleText(page), /runtime is up to date/);
    assert.equal(await page.evaluate(() => window.__btRequests.length), 1, "no second device chooser");
    assert.deepEqual(page.errors, []);
    await page.close();
});

test("wrong saved PIN: the PIN dialog asks, the right PIN uploads", { timeout: 180000 }, async () => {
    const page = await openEditor({ storage: { "espblocks.ble.pending": "000000", "espblocks.connection": "ble" } });
    await download(page);
    await page.waitForSelector("#esp-ble-pin-input", { timeout: 30000 });
    assert.match(await page.locator("#esp-ble-pin-message").textContent(), /not accepted/);
    await page.locator("#esp-ble-pin-input").fill(PIN);
    await page.locator("#esp-ble-pin-ok").click();
    await waitNotice(page, /uploaded over Bluetooth/);
    assert.ok(fs.existsSync(path.join(page.flash, "program.py")));
    await page.close();
});

test("cancelling the PIN dialog fails the upload with a clear message and writes nothing", { timeout: 120000 }, async () => {
    const page = await openEditor({ storage: { "espblocks.ble.pending": "000000", "espblocks.connection": "ble" } });
    await download(page);
    await page.waitForSelector("#esp-ble-pin-cancel", { timeout: 30000 });
    await page.locator("#esp-ble-pin-cancel").click();
    await waitNotice(page, /Upload failed: Cancelled/);
    assert.ok(!fs.existsSync(path.join(page.flash, "program.py")));
    await page.close();
});

test("five wrong PINs lock the board; the message says how long", { timeout: 180000 }, async () => {
    const page = await openEditor({ storage: { "espblocks.ble.pending": "000000", "espblocks.connection": "ble" } });
    await download(page);
    for (let i = 0; i < 4; i++) {
        await page.waitForSelector("#esp-ble-pin-input", { timeout: 30000 });
        await page.locator("#esp-ble-pin-input").fill("11111" + i);
        await page.locator("#esp-ble-pin-ok").click();
        await page.waitForTimeout(300);
    }
    await waitNotice(page, /Too many wrong PINs/);
    await page.close();
});

test("device not found: clear message, no crash", { timeout: 120000 }, async () => {
    const page = await openEditor({ bt: { notFound: true }, storage: { "espblocks.connection": "ble" } });
    await download(page);
    await waitNotice(page, /No board was chosen or found/);
    assert.match((await notices(page)).join("\n"), /Bluetooth upload is enabled/);
    assert.deepEqual(page.errors, []);
    await page.close();
});

test("browser without Web Bluetooth: the Bluetooth dialog and Download explain it", { timeout: 120000 }, async () => {
    const page = await openEditor({ bt: { noBluetooth: true }, storage: { "espblocks.connection": "ble" } });
    await clickHeader(page, "#esp-ble-button");
    assert.equal(await page.locator("#esp-ble-use").isDisabled(), true);
    assert.match(await page.locator("#esp-ble-support").textContent(), /Web Bluetooth/);
    await page.locator("#esp-ble-close").click();
    await download(page);
    await waitNotice(page, /Bluetooth upload is not available/);
    await page.close();
});

test("Web-bit V2 has no Bluetooth: the dialog is disabled and Download says why", { timeout: 120000 }, async () => {
    const page = await openEditor({ boardId: "webbitv2", storage: { "espblocks.board": "webbitv2", "espblocks.connection": "ble" } });
    await clickHeader(page, "#esp-ble-button");
    assert.equal(await page.locator("#esp-ble-use").isDisabled(), true);
    assert.match(await page.locator("#esp-ble-support").textContent(), /Web-bit V2 has no Bluetooth/);
    await page.locator("#esp-ble-close").click();
    await download(page);
    await waitNotice(page, /Web-bit V2 has no Bluetooth/);
    assert.equal(page.sim.starts, 0);
    await page.close();
});

test("link cut mid-upload: the first Download fails, the retry succeeds and no .part is left", { timeout: 180000 }, async () => {
    const page = await openEditor({
        storage: { "espblocks.ble.pending": PIN, "espblocks.connection": "ble" },
        mutateWrite: (n, data, s) => { if (n === 12 && s.starts === 1) s.board.kill(); return undefined; }
    });
    await download(page);
    await waitNotice(page, /Upload failed/);
    assert.ok(!fs.existsSync(path.join(page.flash, "lib/espbits/VERSION")), "VERSION is written last, so the runtime is not marked complete");
    await page.evaluate(() => { window.__espNotices = []; });
    await download(page);
    await waitNotice(page, /uploaded over Bluetooth/);
    assert.match(fs.readFileSync(path.join(page.flash, "program.py"), "utf8"), /show_string\("Hi"\)/);
    const left = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (f.endsWith(".part")) left.push(f); } })(page.flash);
    assert.deepEqual(left, []);
    await page.close();
});

test("connection chooser appears once Bluetooth was set up; USB stays the default before", { timeout: 180000 }, async () => {
    const usbRoot = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-usb-"));
    // before any setup: Download goes straight to USB (no dialog)
    const plain = await openEditor({ usbRoot });
    await download(plain);
    await plain.waitForFunction(() => /Board console \(running\)/.test((document.querySelector("#esp-console") || {}).textContent || ""), null, { timeout: 60000 });
    assert.equal(await plain.locator("#esp-conn").count(), 0);
    assert.ok(fs.existsSync(path.join(usbRoot, "program.py")));
    plain.proc.kill();
    await plain.close();

    // with a saved PIN and both APIs present: the chooser asks, "Bluetooth" uploads over the radio
    const page = await openEditor({ usbRoot: fs.mkdtempSync(path.join(os.tmpdir(), "e2e-usb-")), storage: { "espblocks.ble.ESPBlocks-1A2B": PIN } });
    await download(page);
    await page.waitForSelector("#esp-conn", { timeout: 30000 });
    await page.locator("#esp-conn-remember").check();
    await page.locator("#esp-conn-ble").click();
    await waitNotice(page, /uploaded over Bluetooth/);
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.connection")), "ble");
    page.proc.kill();
    await page.close();
});

test("enable over USB: runtime, boot files and /ble.json are written, the PIN is shown and saved", { timeout: 180000 }, async () => {
    const usbRoot = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-usb-"));
    const page = await openEditor({ usbRoot });
    await clickHeader(page, "#esp-ble-button");
    await page.locator("#esp-ble-enable").click();
    await page.waitForFunction(() => /Enabled\./.test(document.querySelector("#esp-ble-status").textContent), null, { timeout: 90000 });
    const pin = (await page.locator("#esp-ble-pin-shown").textContent()).trim();
    assert.match(pin, /^\d{6}$/);
    const cfg = JSON.parse(fs.readFileSync(path.join(usbRoot, "ble.json"), "utf8"));
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.board, "iotbit");
    assert.equal(cfg.pin_hash, require("crypto").createHash("sha256").update(cfg.salt + pin).digest("hex"));
    assert.ok(fs.existsSync(path.join(usbRoot, "lib/espbits/_bleproto.py")));
    assert.ok(fs.existsSync(path.join(usbRoot, "main.py")) && fs.existsSync(path.join(usbRoot, "program.py")));
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.ble.pending")), pin);

    page.proc.kill();
    await page.close();
});

// (the MicroPython unix port exits on the soft reset Ctrl-D, so disabling runs in a second process on the same directory)
test("disable over USB: /ble.json is removed and the saved PINs are forgotten", { timeout: 180000 }, async () => {
    const usbRoot = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-usb-"));
    fs.writeFileSync(path.join(usbRoot, "ble.json"), '{"enabled": true}');
    const page = await openEditor({ usbRoot, storage: { "espblocks.ble.pending": PIN } });
    await clickHeader(page, "#esp-ble-button");
    await page.locator("#esp-ble-disable").click();
    await page.waitForFunction(() => /off on the board/.test(document.querySelector("#esp-ble-status").textContent), null, { timeout: 60000 });
    assert.ok(!fs.existsSync(path.join(usbRoot, "ble.json")));
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.ble.pending")), null);
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.connection")), "usb");
    page.proc.kill();
    await page.close();
});
