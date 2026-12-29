// android.test.js - Playwright tests of the Android path: an Android user agent, a touch tablet viewport and a mocked
// navigator.usb with a CH340 (the Fox:bit chip). The REAL WebUSB driver of the editor runs in the page; only the
// USBDevice is fake. Bulk OUT bytes go to a REAL MicroPython raw REPL (unix port) and its output comes back as bulk IN
// data, so Download exercises the whole chain. navigator.serial exists but is empty, like Chrome on Android 13.
// Screenshots of the dialogs (portrait + landscape) go to $ANDROID_SHOTS when set. Needs `npm run build` first.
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
const IGNORED = [/Permissions policy violation: unload/];
const DESKTOP_SITE_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36";
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 13; 21051182G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36";
const PROGRAM = 'basic.showString("Hi")\n';
const SHOTS = process.env.ANDROID_SHOTS;

let server, baseUrl, browser;
test.before(async () => {
    server = await serve(path.join(ROOT, "built/packaged"), 0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
});
test.after(async () => { await browser.close(); server.close(); });

/** Init script: fake navigator.usb with a CH340 device, empty navigator.serial, scripted esptool-js. */
const FAKES = () => {
    window.__usb = { controls: [], requests: 0, bulkOut: 0, calls: [], serialRequests: 0 };
    const waiters = [];
    const queue = [];
    const flush = () => { while (waiters.length && queue.length) waiters.shift()({ status: "ok", data: new DataView(Uint8Array.from(queue.shift()).buffer) }); };
    window.__rxPush = bytes => { queue.push(bytes); flush(); };
    window.__espUploadRoot = window.__uploadRoot;
    const device = {
        vendorId: 0x1a86, productId: 0x7523, productName: "USB Serial", opened: false, configuration: null,
        configurations: [{ configurationValue: 1, interfaces: [{ interfaceNumber: 0, alternates: [{ alternateSetting: 0, interfaceClass: 0xff, interfaceSubclass: 1, interfaceProtocol: 2,
            endpoints: [{ endpointNumber: 2, direction: "in", type: "bulk", packetSize: 32 }, { endpointNumber: 2, direction: "out", type: "bulk", packetSize: 32 }] }] }] }],
        async open() { this.opened = true; },
        async close() { this.opened = false; },
        async selectConfiguration() { this.configuration = this.configurations[0]; },
        async claimInterface() { if (window.__usbClaimFail) { const e = new Error("Unable to claim interface."); e.name = "NetworkError"; throw e; } },
        async releaseInterface() { },
        async selectAlternateInterface() { },
        async controlTransferOut(s) { window.__usb.controls.push([s.request, s.value, s.index]); return { status: "ok", bytesWritten: 0 }; },
        transferIn() { return new Promise(r => { waiters.push(r); flush(); }); },
        async transferOut(ep, data) { window.__usb.bulkOut += data.length; if (window.__serialWrite) await window.__serialWrite(Array.from(data)); return { status: "ok", bytesWritten: data.length }; },
        async clearHalt() { }
    };
    const usb = {
        getDevices: async () => (window.__usb.granted ? [device] : []),
        requestDevice: async o => {
            window.__usb.requests++;
            window.__usb.filters = o.filters;
            if (window.__usbGestureFail > 0) { window.__usbGestureFail--; const e = new Error("Must be handling a user gesture to show a permission request."); e.name = "SecurityError"; throw e; }
            if (window.__usbNone) { const e = new Error("No device selected."); e.name = "NotFoundError"; throw e; }
            window.__usb.granted = true;
            return device;
        },
        addEventListener() { }, removeEventListener() { }
    };
    Object.defineProperty(navigator, "usb", { value: usb, configurable: true });
    // Chrome on Android 13: Web Serial exists but never lists wired adapters
    Object.defineProperty(navigator, "serial", { value: { getPorts: async () => [], requestPort: async () => { window.__usb.serialRequests++; const e = new Error("No port selected by the user."); e.name = "NotFoundError"; throw e; } }, configurable: true });
    window.__espFlasherEsptool = {
        Transport: class { constructor(port) { this.port = port; } async disconnect() { await this.port.close(); } },
        ESPLoader: class {
            constructor(o) { this.o = o; this.chip = { CHIP_NAME: "ESP32-D0WDQ6" }; window.__usb.calls.push(["loader", o.baudrate]); }
            async main() {
                const port = this.o.transport.port;
                await port.open({ baudRate: this.o.romBaudrate });
                await port.setSignals({ dataTerminalReady: false, requestToSend: true });
                await port.setSignals({ dataTerminalReady: true, requestToSend: false });
                await port.setBaudRate(this.o.baudrate);
                return "ESP32-D0WDQ6";
            }
            async detectFlashSize() { return "4MB"; }
            async writeFlash(o) { o.reportProgress(0, 1, 2); o.reportProgress(0, 2, 2); }
            async after() { }
        }
    };
};

/** Opens the editor as an Android tablet (touch, given viewport) with a project. */
async function openTablet(spec, ...inits) {
    // spec: viewport size plus optional `ua` (default Android), `query` (page address suffix) and `isMobile` (coarse primary pointer, 5 touch points)
    const { ua, query, isMobile, ...viewport } = spec;
    const context = await browser.newContext({ userAgent: ua || ANDROID_UA, viewport, hasTouch: true, isMobile: !!isMobile, acceptDownloads: true });
    const page = await context.newPage();
    page.errors = [];
    page.on("console", m => { if (m.type() === "error" && !IGNORED.some(r => r.test(m.text()))) page.errors.push(m.text()); });
    page.on("pageerror", e => { if (!/reading 'config'/.test(e.message)) page.errors.push("pageerror: " + e.message); });
    if (isMobile) await page.addInitScript(() => Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true }));    // headless reports 1; real tablets 5+
    for (const i of inits) await page.addInitScript(i);
    await page.addInitScript(FAKES);
    await page.goto(baseUrl + "/index.html" + (query || ""), { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    await page.locator(".newprojectcard").tap();
    await page.waitForSelector("#esp-flash-button", { state: "attached", timeout: 30000 });
    await page.waitForTimeout(2500);
    return page;
}

/** Taps a header control with a finger, through the "Device" menu when the bar shows it there (editor/header-bar.ts). */
async function tapHeader(page, selector) {
    const control = page.locator(selector);
    await control.waitFor({ state: "attached", timeout: 30000 });
    let lastError;
    for (let attempt = 0; attempt < 8; attempt++) {
        await page.waitForTimeout(200);                              // the bar lays itself out on a timer
        try {
            if (!(await control.isVisible())) await page.locator("#esp-header-menu-button").tap({ timeout: 3000 });
            await control.tap({ timeout: 3000 });
            return;
        } catch (e) { lastError = e; }
    }
    throw lastError;
}

/** Saves a screenshot when ANDROID_SHOTS is set. */
async function shot(page, name) { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + ".png") }); }

const notices = page => page.evaluate(() => window.__espNotices || []);
const waitNotice = (page, re) => page.waitForFunction(r => (window.__espNotices || []).some(n => new RegExp(r).test(n)), re.source, { timeout: 60000 });

/** Replaces main.ts through the JavaScript tab. */
async function setJavaScript(page, code) {
    await page.locator(".javascript-menuitem").first().click();
    await page.waitForFunction(() => window.monaco && monaco.editor.getModels().some(m => /main\.ts/.test(m.uri.toString())));
    await page.evaluate(c => monaco.editor.getModels().find(m => /main\.ts/.test(m.uri.toString())).setValue(c), code);
    await page.waitForTimeout(4000);
}

test("android: Download uploads over WebUSB (CH340) although navigator.serial is empty", { timeout: 240000 }, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-android-"));
    const proc = spawn(MICROPYTHON, ["-i"], { cwd: root });
    const page = await openTablet({ width: 800, height: 1280 }, `window.__uploadRoot = ${JSON.stringify(root)};`);
    await page.exposeFunction("__serialWrite", bytes => { proc.stdin.write(Buffer.from(bytes)); });
    proc.stdout.on("data", d => page.evaluate(b => window.__rxPush && window.__rxPush(b), Array.from(d)).catch(() => { }));
    try {
        await setJavaScript(page, PROGRAM);
        await page.locator(".download-button:visible").first().tap();
        await page.waitForFunction(() => /Board console \(running\)/.test((document.querySelector("#esp-console") || {}).textContent || ""), null, { timeout: 120000 });
        await shot(page, "portrait-console");
        const usb = await page.evaluate(() => window.__usb);
        assert.equal(usb.requests, 1, "one chooser");
        assert.ok(usb.filters.some(f => f.vendorId === 0x1a86) && usb.filters.some(f => f.vendorId === 0x303a));
        assert.deepEqual(usb.controls.slice(0, 5).map(c => c[0]), [0xa1, 0x9a, 0x9a, 0x9a, 0xa4]);     // CH340 init sequence
        assert.ok(usb.bulkOut > 1000);
        assert.match(fs.readFileSync(path.join(root, "program.py"), "utf8"), /basic\.show_string\("Hi"\)/);
        assert.ok(fs.existsSync(path.join(root, "lib/espbits/boot.py")));
        assert.deepEqual(page.errors, []);
    } finally {
        proc.kill();
        await page.context().close();
    }
});

test("android: an empty or cancelled chooser explains cable / OTG and does not open a second chooser", { timeout: 240000 }, async () => {
    const page = await openTablet({ width: 1280, height: 800 }, "window.__usbNone = true;");
    await setJavaScript(page, PROGRAM);
    await page.locator(".download-button:visible").first().tap();
    await waitNotice(page, /Upload failed/);
    const text = (await notices(page)).join("\n");
    assert.match(text, /data cable/);
    assert.match(text, /OTG/);
    assert.equal((await page.evaluate(() => window.__usb.requests)), 1, "no retry after a cancel");
    await page.context().close();
});

test("android: flasher dialog over WebUSB (portrait + landscape), 230400 baud default, reset lines and baud change reach the CH340", { timeout: 240000 }, async () => {
    for (const viewport of [{ width: 800, height: 1280 }, { width: 1280, height: 800 }]) {
        const orient = viewport.width < viewport.height ? "portrait" : "landscape";
        const page = await openTablet(viewport);
        await tapHeader(page, "#esp-flash-button");
        const notice = await page.locator(".esp-flasher-notice").textContent();
        assert.match(notice, /OTG adapter/);
        assert.equal(await page.locator("#esp-flasher-baud").inputValue(), "230400");
        await shot(page, `flasher-${orient}`);
        // the dialog fits the screen and the buttons are reachable
        const box = await page.locator("#esp-flasher > div").boundingBox();
        assert.ok(box.width <= viewport.width && box.x >= 0 && box.y >= 0, "dialog inside the viewport");
        await page.locator("#esp-flasher-start").tap();
        await page.waitForFunction(() => /MicroPython was flashed/.test(document.querySelector("#esp-flasher-status").textContent), null, { timeout: 60000 });
        await shot(page, `flasher-done-${orient}`);
        const usb = await page.evaluate(() => window.__usb);
        assert.equal(usb.requests, 1);
        assert.deepEqual(usb.calls[0], ["loader", 230400]);
        const regs = usb.controls.map(c => c[0]);
        assert.ok(regs.includes(0xa4), "DTR/RTS written");
        const baud = usb.controls.filter(c => c[0] === 0x9a && c[1] === 0x1312).pop();
        assert.equal(baud[2], 0xe683, "last baud divisor is the 230400 one");
        assert.deepEqual(page.errors, []);
        await page.context().close();
    }
});

test("android: header bar on a touch tablet in portrait and landscape: toggle free, controls reachable by tap, menu tap keeps the gesture for the chooser", { timeout: 240000 }, async () => {
    for (const viewport of [{ width: 800, height: 1280 }, { width: 1280, height: 800 }]) {
        const orient = viewport.width < viewport.height ? "portrait" : "landscape";
        const page = await openTablet(viewport);
        await page.waitForTimeout(1500);
        await shot(page, `header-${orient}`);
        // nothing of ours covers PXT's Blocks / JavaScript toggle
        const covered = await page.evaluate(() => {
            const t = document.querySelector(".editor-menuitem").getBoundingClientRect();
            return [t.left + 5, t.left + t.width / 2, t.right - 5].map(x => { const e = document.elementFromPoint(x, t.top + t.height / 2); return !!(e && (e.closest("[id^='esp-']"))); });
        });
        assert.deepEqual(covered, [false, false, false], "toggle is free in " + orient);
        // every function is a visible control or inside the Device menu
        for (const id of ["esp-flash-button", "esp-board-button", "esp-ble-button", "esp-radio-button", "esp-wifi-button"]) {
            const box = await page.locator("#" + id).boundingBox();
            const inMenu = !box || box.width === 0;
            if (inMenu) assert.ok(await page.locator("#esp-header-menu-button").isVisible(), id + " needs the Device menu");
            else assert.ok(box.x >= 0 && box.x + box.width <= viewport.width, id + " inside the window");
        }
        // open the Radio dialog by touch, then the flasher through the menu path and press start: the chooser opens (gesture intact)
        await tapHeader(page, "#esp-radio-button");
        await page.waitForTimeout(600);
        await shot(page, `radio-${orient}`);
        await page.locator("body > div[id^='esp-'] button", { hasText: "Close" }).first().tap();
        await tapHeader(page, "#esp-flash-button");
        await page.locator("#esp-flasher-start").tap();
        await page.waitForFunction(() => window.__usb.requests >= 1, null, { timeout: 30000 });
        assert.deepEqual(page.errors, []);
        await page.context().close();
    }
});

test("desktop-site tablet (Linux user agent, touch, coarse primary pointer) is detected: WebUSB is used and shown in the flasher", { timeout: 240000 }, async () => {
    const page = await openTablet({ width: 1280, height: 800, ua: DESKTOP_SITE_UA, isMobile: true });
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches && navigator.maxTouchPoints > 1), true, "the emulation is a coarse touch device");
    await tapHeader(page, "#esp-flash-button");
    assert.match(await page.locator("#esp-flasher-method").textContent(), /^USB method: WebUSB/);
    await page.locator("#esp-flasher-start").tap();
    await page.waitForFunction(() => /MicroPython was flashed/.test(document.querySelector("#esp-flasher-status").textContent), null, { timeout: 60000 });
    assert.match(await page.locator("#esp-flasher-log").textContent(), /USB method: WebUSB/);
    const usb = await page.evaluate(() => window.__usb);
    assert.equal(usb.requests, 1);
    assert.equal(usb.serialRequests, 0, "Web Serial was not touched");
    await shot(page, "desktop-site-flasher");
    await page.context().close();
});

test("desktop Linux without touch stays on Web Serial", { timeout: 120000 }, async () => {
    const page = await openTablet({ width: 1280, height: 800, ua: DESKTOP_SITE_UA });      // hasTouch but a fine primary pointer
    await tapHeader(page, "#esp-flash-button");
    assert.match(await page.locator("#esp-flasher-method").textContent(), /^USB method: Web Serial/);
    await page.context().close();
});

test("manual switch: an empty chooser offers 'Try the other USB method', the choice is stored and used by the flasher", { timeout: 240000 }, async () => {
    const page = await openTablet({ width: 1280, height: 800 }, "window.__usbNone = true;");
    await setJavaScript(page, PROGRAM);
    await page.locator(".download-button:visible").first().tap();
    await page.waitForSelector("#esp-usb-method-switch", { timeout: 60000 });
    assert.match(await page.locator("#esp-usb-method").textContent(), /data cable/);
    assert.match(await page.locator("#esp-usb-method-current").textContent(), /WebUSB/);
    assert.equal(await page.evaluate(() => window.__usb.requests), 1);
    await shot(page, "method-dialog");
    await page.locator("#esp-usb-method-switch").tap();
    assert.match(await page.locator("#esp-usb-method-current").textContent(), /Web Serial\. Now press the button again/);
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.usb")), "serial");
    assert.equal(await page.evaluate(() => window.__usb.serialRequests), 0, "the switch alone opens no chooser");
    await page.locator("#esp-usb-method-close").tap();
    // the next tap uses Web Serial (the fake one is empty too) and offers the way back
    await page.locator(".download-button:visible").first().tap();
    await page.waitForSelector("#esp-usb-method-switch", { timeout: 60000 });
    assert.equal(await page.evaluate(() => window.__usb.serialRequests), 1);
    assert.match(await page.locator("#esp-usb-method-switch").textContent(), /WebUSB/);
    await page.locator("#esp-usb-method-close").tap();
    // flasher: shows the method, reports the failed chooser and offers the switch
    await tapHeader(page, "#esp-flash-button");
    assert.match(await page.locator("#esp-flasher-method").textContent(), /^USB method: Web Serial/);
    await page.locator("#esp-flasher-start").tap();
    await page.waitForSelector("#esp-flasher-switch", { state: "visible", timeout: 30000 });
    await page.locator("#esp-flasher-switch").tap();
    assert.match(await page.locator("#esp-flasher-method").textContent(), /^USB method: WebUSB/);
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.usb")), "webusb");
    await page.context().close();
});

test("manual switch by address: ?usb=serial is stored, ?usb=auto forgets it", { timeout: 120000 }, async () => {
    const page = await openTablet({ width: 1280, height: 800, query: "?usb=serial" });
    await tapHeader(page, "#esp-flash-button");
    assert.match(await page.locator("#esp-flasher-method").textContent(), /^USB method: Web Serial/);
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.usb")), "serial");
    await page.context().close();
});

test("claim failure (OS driver owns the adapter) offers the way back: flasher method line and Download dialog switch to Web Serial", { timeout: 240000 }, async () => {
    const page = await openTablet({ width: 1280, height: 800 }, "window.__usbClaimFail = true;");
    // flasher: the method line is tappable before any attempt; here the failure shows the switch button as well
    await tapHeader(page, "#esp-flash-button");
    assert.match(await page.locator("#esp-flasher-method").textContent(), /^USB method: WebUSB \(tap to change\)/);
    await page.locator("#esp-flasher-start").tap();
    await page.waitForSelector("#esp-flasher-switch", { state: "visible", timeout: 30000 });
    assert.match(await page.locator("#esp-flasher-error").textContent(), /could not be opened|Failed to open/);
    await page.locator("#esp-flasher-switch").tap();
    assert.match(await page.locator("#esp-flasher-method").textContent(), /^USB method: Web Serial/);
    await page.locator("#esp-flasher-start").tap();
    await page.waitForFunction(() => window.__usb.serialRequests >= 1, null, { timeout: 30000 });
    await page.locator("#esp-flasher-close").tap();
    // permanently tappable method line: back to WebUSB without any failure
    await tapHeader(page, "#esp-flash-button");
    await page.locator("#esp-flasher-method").tap();
    assert.match(await page.locator("#esp-flasher-method").textContent(), /^USB method: WebUSB/);
    await page.locator("#esp-flasher-close").tap();
    await page.evaluate(() => localStorage.removeItem("espblocks.usb"));
    // Download: claim fails -> dialog with the switch -> Web Serial is used on the next tap
    const before = await page.evaluate(() => window.__usb.serialRequests);
    await setJavaScript(page, PROGRAM);
    await page.locator(".download-button:visible").first().tap();
    await page.waitForSelector("#esp-usb-method-switch", { timeout: 60000 });
    assert.match(await page.locator("#esp-usb-method").textContent(), /claim the USB interface/);
    await page.locator("#esp-usb-method-switch").tap();
    await page.locator("#esp-usb-method-close").tap();
    await page.locator(".download-button:visible").first().tap();
    await page.waitForFunction(b => window.__usb.serialRequests > b, before, { timeout: 60000 });
    await page.context().close();
});

test("expired user activation: a clear 'Tap here to choose the board' button opens the chooser from the tap and the upload goes on", { timeout: 240000 }, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-gesture-"));
    const proc = spawn(MICROPYTHON, ["-i"], { cwd: root });
    const page = await openTablet({ width: 1280, height: 800 }, `window.__uploadRoot = ${JSON.stringify(root)}; window.__usbGestureFail = 1;`);
    await page.exposeFunction("__serialWrite", bytes => { proc.stdin.write(Buffer.from(bytes)); });
    proc.stdout.on("data", d => page.evaluate(b => window.__rxPush && window.__rxPush(b), Array.from(d)).catch(() => { }));
    try {
        await setJavaScript(page, PROGRAM);
        await page.locator(".download-button:visible").first().tap();
        await page.waitForSelector("#esp-usb-tap", { timeout: 60000 });
        assert.equal(await page.evaluate(() => window.__usb.requests), 1, "the first chooser was refused");
        assert.equal(await page.locator("#esp-usb-method").count(), 0, "no raw error dialog");
        await shot(page, "tap-to-choose");
        await page.locator("#esp-usb-tap").tap();
        await page.waitForFunction(() => /Board console \(running\)/.test((document.querySelector("#esp-console") || {}).textContent || ""), null, { timeout: 120000 });
        assert.equal(await page.evaluate(() => window.__usb.requests), 2);
        assert.ok(fs.existsSync(path.join(root, "program.py")));
    } finally {
        proc.kill();
        await page.context().close();
    }
});
