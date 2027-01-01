// flasher.test.js - Playwright tests of the browser firmware flasher (dialog + flow) against the built site.
//
// esptool-js is replaced by a scripted fake through the `window.__espFlasherEsptool` hook, and
// navigator.serial by a stub; the "install runtime" step of the happy path talks to a REAL MicroPython
// raw REPL (unix port) like the download test of e2e.test.js. Needs `npm run build` first.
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
const PINS = require("../../scripts/firmware.json").chips;
const PIN = PINS.ESP32;

const ROOT = path.resolve(__dirname, "../..");
const MICROPYTHON = process.env.MICROPYTHON || path.join(os.homedir(), "tools/micropython-v1.29.0/bin/micropython");
const IGNORED = [/Permissions policy violation: unload/];

let server, baseUrl, browser;
test.before(async () => {
    server = await serve(path.join(ROOT, "built/packaged"), 0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
});
test.after(async () => { await browser.close(); server.close(); });

/**
 * Init script: fake serial port (bytes go to Node when a board process is attached) and a scripted
 * esptool-js. Behaviour switches live in window.__mock; every call is recorded in window.__calls.
 */
const FAKES = () => {
    window.__calls = [];
    window.__mock = window.__mock || { chip: "ESP32-D0WDQ6", writeSteps: 3, stepDelay: 0 };
    let controller;
    const port = {
        readable: null, writable: null,
        open() {
            this.readable = new ReadableStream({ start(c) { controller = c; } });
            this.writable = new WritableStream({ write(chunk) { return window.__serialWrite ? window.__serialWrite(Array.from(chunk)) : undefined; } });
            return Promise.resolve();
        },
        close() { return Promise.resolve(); },
        setSignals() { return Promise.resolve(); }
    };
    window.__rxPush = bytes => controller && controller.enqueue(new Uint8Array(bytes));
    window.__espUploadRoot = window.__uploadRoot;
    if (!window.__noSerial) {
        Object.defineProperty(navigator, "serial", {
            value: { getPorts: async () => [port], requestPort: async () => { window.__calls.push(["requestPort"]); return port; } }, configurable: true
        });
    } else {
        Object.defineProperty(navigator, "serial", { value: undefined, configurable: true });
    }
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    window.__espFlasherEsptool = {
        Transport: class { constructor() { window.__calls.push(["transport"]); } async disconnect() { window.__calls.push(["disconnect"]); } },
        ESPLoader: class {
            constructor(o) { window.__calls.push(["loader", o.baudrate, o.romBaudrate]); this.chip = { CHIP_NAME: window.__mock.chip }; }
            async main() { return window.__mock.chip + " (revision v1.0)"; }
            async detectFlashSize() { return "8MB"; }
            async readFlash(addr, size, cb) {
                window.__calls.push(["readFlash", addr, size]);
                for (let i = 1; i <= 4; i++) { await sleep(5); cb(new Uint8Array(1), i, 4); }
                if (window.__mock.afterLastBackupPacket) window.__mock.afterLastBackupPacket();    // e.g. the user presses Cancel
                return new Uint8Array(2048).fill(0xAB);
            }
            async writeFlash(o) {
                const f = o.fileArray[0];
                window.__calls.push(["writeFlash", f.address, f.data.length, f.data[0], o.eraseAll, o.flashSize]);
                for (let i = 1; i <= window.__mock.writeSteps; i++) { await sleep(window.__mock.stepDelay); o.reportProgress(0, i, window.__mock.writeSteps); }
            }
            async after(mode) { window.__calls.push(["after", mode]); }
        }
    };
};

/** Opens the editor (with a project) on a page with the fakes installed; extra init scripts run first. */
async function openEditor(...inits) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
    page.errors = [];
    page.on("console", m => { if (m.type() === "error" && !IGNORED.some(r => r.test(m.text()))) page.errors.push(m.text()); });
    page.on("pageerror", e => { if (!/reading 'config'/.test(e.message)) page.errors.push("pageerror: " + e.message); });
    for (const i of inits) await page.addInitScript(i);
    await page.addInitScript(FAKES);
    await page.goto(baseUrl + "/index.html", { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    await page.locator(".newprojectcard").click();
    await page.waitForSelector("#esp-flash-button", { state: "attached", timeout: 30000 });
    return page;
}

/** Opens the dialog and presses start. */
async function startFlash(page) {
    await clickHeader(page, "#esp-flash-button");
    await page.locator("#esp-flasher-start").click();
}

// ESP_SHOTS = directory for screenshots
const shotOf = (page, name) => process.env.ESP_SHOTS ? page.screenshot({ path: path.join(process.env.ESP_SHOTS, name) }) : Promise.resolve();
const calls = page => page.evaluate(() => window.__calls);
// the runtime install streams every file through a real raw REPL in 256-byte chunks with short pauses: ~20 s when idle, so it
// gets a long limit (the fake flash steps finish in well under a second); a hang still fails, just later
const statusIs = (page, re, timeout = 30000) => page.waitForFunction(r => new RegExp(r).test(document.querySelector("#esp-flasher-status").textContent), re.source, { timeout });

test("flasher happy path: writes the pinned image at 0x1000, resets, then installs the runtime", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-flash-"));
    const proc = spawn(MICROPYTHON, ["-i"], { cwd: root });
    const page = await openEditor(`window.__uploadRoot = ${JSON.stringify(root)};`);
    await page.exposeFunction("__serialWrite", bytes => { proc.stdin.write(Buffer.from(bytes)); });
    proc.stdout.on("data", d => page.evaluate(b => window.__rxPush && window.__rxPush(b), Array.from(d)).catch(() => { }));
    await startFlash(page);
    await statusIs(page, /MicroPython was flashed/);
    const c = await calls(page);
    assert.deepEqual(c.find(x => x[0] === "loader"), ["loader", 460800, 115200]);
    assert.deepEqual(c.find(x => x[0] === "writeFlash"), ["writeFlash", PIN.offset, PIN.size, 0xE9, true, "keep"]);
    assert.ok(c.some(x => x[0] === "after" && x[1] === "hard_reset"));
    assert.ok(!c.some(x => x[0] === "readFlash"), "no backup unless asked");
    assert.ok(c.some(x => x[0] === "disconnect"));
    assert.match(await page.locator("#esp-flasher-log").textContent(), /matches the pinned value/);

    await page.locator("#esp-flasher-install").click();
    await statusIs(page, /Runtime installed/, 180000);
    assert.ok(fs.existsSync(path.join(root, "lib/espbits/boot.py")));
    assert.match(fs.readFileSync(path.join(root, "program.py"), "utf8"), /show_string\("Hello"\)/);
    assert.deepEqual(page.errors, []);
    proc.kill();
    await page.close();
});

test("flasher: a firmware with the wrong hash is rejected before anything is erased or written", async () => {
    const page = await openEditor();
    await page.route("**/firmware/*.bin", async route => {
        const res = await route.fetch();
        const body = Buffer.from(await res.body());
        body[100] ^= 0xFF;                       // one flipped byte: same size, different hash
        await route.fulfill({ response: res, body });
    });
    await startFlash(page);
    await page.waitForFunction(() => /integrity check/.test(document.querySelector("#esp-flasher-error").textContent), null, { timeout: 30000 });
    const c = await calls(page);
    assert.ok(!c.some(x => x[0] === "writeFlash" || x[0] === "readFlash"), "board must not be erased, written or read: " + JSON.stringify(c));
    assert.equal(await page.locator("#esp-flasher-install").isVisible(), false);
    await page.close();
});

test("flasher: backup first reads the whole flash, offers the file, then writes", async () => {
    const page = await openEditor();
    await clickHeader(page, "#esp-flash-button");
    await page.locator("#esp-flasher-backup").check();
    const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 30000 }),
        page.locator("#esp-flasher-start").click()
    ]);
    assert.match(download.suggestedFilename(), /^flash-backup-esp32-.*\.bin$/);
    const file = path.join(os.tmpdir(), "espblocks-backup-" + Date.now() + ".bin");
    await download.saveAs(file);
    assert.equal(fs.statSync(file).size, 2048);
    await statusIs(page, /MicroPython was flashed/);
    const c = await calls(page);
    assert.deepEqual(c.find(x => x[0] === "readFlash"), ["readFlash", 0, 8 * 1024 * 1024]);
    assert.ok(c.findIndex(x => x[0] === "readFlash") < c.findIndex(x => x[0] === "writeFlash"), "backup before erase");
    await page.close();
});

test("flasher: cancel during the write stops and warns that the board may have no firmware", async () => {
    const page = await openEditor(() => { window.__mock = { chip: "ESP32-D0WDQ6", writeSteps: 100, stepDelay: 100 }; });
    await startFlash(page);
    await statusIs(page, /Writing/);
    await page.locator("#esp-flasher-close").click();           // button reads "Cancel" while running
    await page.waitForFunction(() => /Cancelled/.test(document.querySelector("#esp-flasher-error").textContent), null, { timeout: 15000 });
    assert.match(await page.locator("#esp-flasher-error").textContent(), /may have no firmware/);
    assert.ok((await calls(page)).some(x => x[0] === "disconnect"), "port released after cancel");
    assert.equal(await page.locator("#esp-flasher-install").isVisible(), false);
    await page.close();
});

test("flasher: a Cancel during the last backup packet does not start the erase", async () => {
    const page = await openEditor(() => {
        window.__mock = { chip: "ESP32-D0WDQ6", writeSteps: 3, stepDelay: 0, afterLastBackupPacket: () => document.querySelector("#esp-flasher-close").click() };
    });
    await clickHeader(page, "#esp-flash-button");
    await page.locator("#esp-flasher-backup").check();
    await page.locator("#esp-flasher-start").click();
    await page.waitForFunction(() => /Cancelled/.test(document.querySelector("#esp-flasher-error").textContent), null, { timeout: 15000 });
    const c = await calls(page);
    assert.ok(c.some(x => x[0] === "readFlash"), "the backup ran");
    assert.ok(!c.some(x => x[0] === "writeFlash"), "nothing was erased or written: " + JSON.stringify(c));
    assert.ok(c.some(x => x[0] === "disconnect"), "port released after cancel");
    await page.close();
});

test("flasher: an ESP32-S2 gets its own pinned image", async () => {
    const page = await openEditor(() => { window.__mock = { chip: "ESP32-S2", writeSteps: 3, stepDelay: 0 }; });
    await startFlash(page);
    await statusIs(page, /MicroPython was flashed/);
    const s2 = PINS["ESP32-S2"];
    assert.deepEqual((await calls(page)).find(x => x[0] === "writeFlash"), ["writeFlash", s2.offset, s2.size, 0xE9, true, "keep"]);
    assert.match(await page.locator("#esp-flasher-log").textContent(), /ESP32_GENERIC_S2/);
    await page.close();
});

test("flasher: a chip without firmware (ESP32-S3) is refused", async () => {
    const page = await openEditor(() => { window.__mock = { chip: "ESP32-S3", writeSteps: 3, stepDelay: 0 }; });
    await startFlash(page);
    await page.waitForFunction(() => /ESP32-S3/.test(document.querySelector("#esp-flasher-error").textContent), null, { timeout: 30000 });
    assert.ok(!(await calls(page)).some(x => x[0] === "writeFlash"));
    await page.close();
});

test("flasher: a local file is sanity checked and written without a pinned hash", async () => {
    const page = await openEditor();
    await clickHeader(page, "#esp-flash-button");
    await page.locator("#esp-flasher-file").setInputFiles({ name: "bad.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(300 * 1024, 1) });
    await page.locator("#esp-flasher-start").click();
    await page.waitForFunction(() => /does not look like/.test(document.querySelector("#esp-flasher-error").textContent), null, { timeout: 15000 });
    const good = Buffer.alloc(300 * 1024, 2); good[0] = 0xE9;
    await page.locator("#esp-flasher-file").setInputFiles({ name: "own.bin", mimeType: "application/octet-stream", buffer: good });
    await page.locator("#esp-flasher-start").click();
    await statusIs(page, /MicroPython was flashed/);
    assert.deepEqual((await calls(page)).find(x => x[0] === "writeFlash"), ["writeFlash", PIN.offset, good.length, 0xE9, true, "keep"]);
    assert.match(await page.locator("#esp-flasher-log").textContent(), /not pinned/);
    await page.close();
});

test("flasher: without Web Serial the dialog explains and the start button is disabled", async () => {
    const page = await openEditor("window.__noSerial = true;");
    await clickHeader(page, "#esp-flash-button");
    assert.match(await page.locator(".esp-flasher-notice").textContent(), /Chrome or Edge/);
    assert.equal(await page.locator("#esp-flasher-start").isDisabled(), true);
    await page.close();
});

test("flasher: the real esptool-js bundle is served and loads as an ES module", async () => {
    const page = await openEditor();
    const names = await page.evaluate(async () => {
        const m = await (new Function("u", "return import(u)"))(new URL("vendor/esptool-js.js", location.href).href);
        return [typeof m.ESPLoader, typeof m.Transport];
    });
    assert.deepEqual(names, ["function", "function"]);
    await page.close();
});

test("flasher: Install runtime only works without any flash; user files stay, nothing is erased, the dialog is locked meanwhile", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-flash-rt-"));
    fs.writeFileSync(path.join(root, "program.py"), "# MY PROGRAM\n");
    fs.writeFileSync(path.join(root, "notes.txt"), "keep me");
    fs.writeFileSync(path.join(root, "main.py"), "print('my own main')\n");
    const proc = spawn(MICROPYTHON, ["-i"], { cwd: root });
    const page = await openEditor(`window.__uploadRoot = ${JSON.stringify(root)};`);
    await page.exposeFunction("__serialWrite", bytes => { proc.stdin.write(Buffer.from(bytes)); });
    proc.stdout.on("data", d => page.evaluate(b => window.__rxPush && window.__rxPush(b), Array.from(d)).catch(() => { }));
    await clickHeader(page, "#esp-flash-button");
    assert.equal(await page.locator("#esp-flasher-install").isVisible(), false, "the post-flash button is still only there after a flash");
    assert.match(await page.locator("#esp-flasher-runtime-note").textContent(), /MicroPython is already on the board/);
    assert.equal(await page.locator("#esp-flasher-runtime-only").isEnabled(), true);
    await shotOf(page, "250-flasher-1280.png");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#esp-flasher-runtime-box").scrollIntoViewIfNeeded();
    await shotOf(page, "250-flasher-390.png");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no horizontal overflow at 390 px");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator("#esp-flasher-runtime-only").click();
    await statusIs(page, /Installing the runtime/);
    for (const id of ["#esp-flasher-runtime-only", "#esp-flasher-start", "#esp-flasher-close"]) assert.equal(await page.locator(id).isDisabled(), true, id + " is locked while it runs");
    await statusIs(page, /Runtime installed; nothing was erased/, 180000);
    const c = await calls(page);
    assert.ok(!c.some(x => ["loader", "writeFlash", "readFlash", "transport"].includes(x[0])), "esptool was never used: " + JSON.stringify(c));
    assert.ok(fs.existsSync(path.join(root, "lib/espbits/boot.py")));
    assert.equal(fs.readFileSync(path.join(root, "program.py"), "utf8"), "# MY PROGRAM\n", "no hello program replaced the user's program");
    assert.equal(fs.readFileSync(path.join(root, "notes.txt"), "utf8"), "keep me");
    assert.equal(fs.readFileSync(path.join(root, "main_backup.py"), "utf8"), "print('my own main')\n", "a foreign main.py is saved first");
    assert.equal(fs.readFileSync(path.join(root, "main.py"), "utf8"), "import espbits.boot as boot\nboot.run()\n");
    assert.match(await page.locator("#esp-flasher-status").textContent(), /saved as \/main_backup\.py/);
    assert.equal(await page.locator("#esp-flasher-runtime-only").isEnabled(), true);
    assert.equal(await page.locator("#esp-flasher-close").isEnabled(), true);
    assert.deepEqual(page.errors, []);
    proc.kill();
    await page.close();
});

test("flasher: Install runtime only without an answering board fails with a clear message and can be tried again", async () => {
    const page = await openEditor();                    // no board process behind the fake port: nothing answers
    await clickHeader(page, "#esp-flash-button");
    await page.locator("#esp-flasher-runtime-only").click();
    await page.waitForFunction(() => /The runtime was not installed/.test(document.querySelector("#esp-flasher-error").textContent), null, { timeout: 60000 });
    assert.match(await page.locator("#esp-flasher-error").textContent(), /Check the cable and press the button again/);
    assert.match(await page.locator("#esp-flasher-error").textContent(), /Nothing on the board was changed/);
    assert.equal(await page.locator("#esp-flasher-status").textContent(), "Failed.");
    assert.equal(await page.locator("#esp-flasher-runtime-only").isEnabled(), true, "another try is possible");
    assert.equal(await page.locator("#esp-flasher-close").isEnabled(), true);
    await page.close();
});
