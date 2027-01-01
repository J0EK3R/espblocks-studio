// devices-add.test.js - Playwright tests of "Add device" in the Devices dialog (task 239), in the built editor.
//
// Boards are simulated: USB = a real MicroPython raw REPL (unix port, with a stand-in machine.unique_id) on a temp directory that
// holds /program.py and the runtime VERSION; Bluetooth = the real board session of ble_sim.js behind a page-side fake
// navigator.bluetooth; WiFi = the real board code behind test/helpers/mini-broker.js. The tests check that Add never writes to a
// board, that it merges into the list, that cancelling is silent and that the dialog works at 390 px. Needs `npm run build`.
// ESP_SHOTS = directory for screenshots (device scale factor 2).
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
const { MqttSim, PROFILE } = require("../webserial/mqtt_sim");

const ROOT = path.resolve(__dirname, "../..");
const MICROPYTHON = process.env.MICROPYTHON || path.join(os.homedir(), "tools/micropython-v1.29.0/bin/micropython");
const IGNORED = [/Permissions policy violation: unload/];
const SHOTS = process.env.ESP_SHOTS;
const PIN = "123456";
const USB_ID = "a1b2c3d4e5f9";          // the stand-in machine.unique_id of the USB board
const BLE_ID = "a1b2c3d4e5f6";          // the id the Bluetooth board simulation reports
const MAC = "a1b2c3d4e5f8";

/** The MicroPython unix port has no machine.unique_id: a stand-in module is put in place before the REPL starts. */
const MACHINE_STUB = `import sys\nclass M:\n    @staticmethod\n    def unique_id(): return bytes.fromhex('${USB_ID}')\nsys.modules['machine']=M()`;

let server, baseUrl, browser;
const boards = [], sims = [];
test.before(async () => {
    server = await serve(path.join(ROOT, "built/packaged"), 0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
});
test.after(async () => { boards.forEach(b => b.kill()); for (const s of sims) await s.dispose(); await browser.close(); server.close(); });

/** Page-side fake of navigator.serial: bytes to the MicroPython process through __serialWrite; `__serialCancel` makes the chooser fail. */
const SERIAL_FAKE = () => {
    let controller;
    const port = {
        readable: null, writable: null,
        open() {
            this.readable = new ReadableStream({ start(c) { controller = c; } });
            this.writable = new WritableStream({ write(chunk) { return window.__serialWrite(Array.from(chunk)); } });
            return Promise.resolve();
        },
        close() { window.__portClosed = (window.__portClosed || 0) + 1; return Promise.resolve(); },
        setSignals() { return Promise.resolve(); }
    };
    window.__rxPush = bytes => controller && controller.enqueue(new Uint8Array(bytes));
    window.__portRequests = 0;
    Object.defineProperty(navigator, "serial", {
        value: {
            getPorts: async () => [],
            requestPort: async () => {
                window.__portRequests++;
                if (window.__serialCancel) { const e = new Error("No port selected by the user."); e.name = "NotFoundError"; throw e; }
                return port;
            }
        }, configurable: true
    });
};

/** Page-side fake of navigator.bluetooth (the board behind it is the real protocol session, see ble.test.js). */
const BT_FAKE = () => {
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
                if (window.__btCancel) { const e = new Error("User cancelled the requestDevice() chooser."); e.name = "NotFoundError"; throw e; }
                return device;
            }
        }, configurable: true
    });
};

/**
 * Opens the editor's home page. opts: storage (localStorage presets), usbRoot (a MicroPython REPL behind navigator.serial),
 * ble (a simulated Bluetooth board; value = flash directory), width.
 */
async function open(opts = {}) {
    const page = await browser.newPage({ viewport: { width: opts.width || 1280, height: opts.width ? 844 : 800 }, deviceScaleFactor: 2 });
    page.errors = [];
    page.on("console", m => { if (m.type() === "error" && !IGNORED.some(r => r.test(m.text()))) page.errors.push(m.text()); });
    page.on("pageerror", e => { if (!/reading 'config'/.test(e.message)) page.errors.push("pageerror: " + e.message); });
    if (opts.usbRoot) {
        const proc = spawn(MICROPYTHON, ["-i", "-c", MACHINE_STUB], { cwd: opts.usbRoot });
        page.proc = proc;
        await page.exposeFunction("__serialWrite", bytes => { proc.stdin.write(Buffer.from(bytes)); });
        proc.stdout.on("data", d => page.evaluate(b => window.__rxPush && window.__rxPush(b), Array.from(d)).catch(() => { }));
        await page.addInitScript(`window.__espUploadRoot = ${JSON.stringify(opts.usbRoot)};`);
        await page.addInitScript(SERIAL_FAKE);
    }
    if (opts.ble) {
        page.sim = { starts: 0, writes: 0, board: null };
        await page.exposeFunction("__btConnect", async () => {
            const s = page.sim;
            if (s.board && !s.board.exited) return;
            s.starts++;
            s.board = new SimBoard(opts.ble, { salt: "0a0b", pin: PIN, board: "foxbit" });
            boards.push(s.board);
            const mine = s.board;
            mine.onData = bytes => { page.evaluate(b => window.__btPush && window.__btPush(b), Array.from(bytes)).catch(() => { }); };
            mine.onExit = () => { page.evaluate(() => window.__btGone && window.__btGone()).catch(() => { }); };
        });
        await page.exposeFunction("__btWrite", async bytes => { page.sim.writes++; await page.sim.board.write(Uint8Array.from(bytes)); });
        await page.addInitScript(BT_FAKE);
    }
    await page.addInitScript(`try { const s = ${JSON.stringify(opts.storage || {})}; for (const k in s) localStorage.setItem(k, s[k]); } catch (e) {}`);
    await page.goto(baseUrl + "/index.html", { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    return page;
}

/** Opens the Devices dialog and then the Add device chooser. */
async function openChooser(page) {
    await clickHeader(page, "#esp-devices-button");
    await page.waitForSelector("#esp-dev-panel");
    await page.locator("#esp-dev-add").click();
    await page.waitForSelector("#esp-add-panel");
}

const result = page => page.locator("#esp-add-result");
const waitResult = (page, re) => page.waitForFunction(r => new RegExp(r).test(document.querySelector("#esp-add-result")?.textContent || ""), re.source, { timeout: 60000 });
const rows = page => page.locator("[id^=esp-dev-row-]");
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const shot = (page, name) => SHOTS ? page.screenshot({ path: path.join(SHOTS, name) }) : Promise.resolve();

/** A directory that looks like the flash of a board with a program for the Fox:bit and the runtime VERSION. */
function usbRoot(withRuntime = true) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-add-usb-"));
    if (withRuntime) {
        fs.writeFileSync(path.join(root, "program.py"), 'from espbits.api import *\nuse_board("foxbit")\nshow_string("Hi")\n');
        fs.mkdirSync(path.join(root, "lib/espbits"), { recursive: true });
        fs.writeFileSync(path.join(root, "lib/espbits/VERSION"), "0123456789abcdef");
    }
    return root;
}
/** The names and sizes of every file under `root` (to prove that nothing was written). */
function snapshot(root) {
    const out = [];
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => e.isDirectory() ? walk(path.join(d, e.name)) : out.push(path.join(d, e.name) + ":" + fs.statSync(path.join(d, e.name)).size));
    walk(root);
    return out.sort();
}

test("USB: Add device > USB cable adds the board with id, type and runtime, writes nothing, closes the port; adding again keeps one row", { timeout: 120000 }, async () => {
    const root = usbRoot();
    const before = snapshot(root);
    const page = await open({ usbRoot: root });
    await openChooser(page);
    await shot(page, "239-chooser-1280.png");
    await page.locator("#esp-add-usb").click();
    await waitResult(page, /Added Fox:bit/);
    assert.match(await result(page).textContent(), /\(USB\), runtime differs/);
    assert.match(await result(page).textContent(), /If a program was running, it is stopped now/);
    await shot(page, "239-added-1280.png");
    await page.locator("#esp-add-cancel").click();
    assert.equal(await rows(page).count(), 1);
    assert.ok(await page.locator("#esp-dev-row-" + USB_ID).isVisible());
    assert.match(await page.locator("#esp-dev-row-" + USB_ID).textContent(), /Fox:bit/);
    assert.deepEqual(snapshot(root), before, "nothing was written to the board");
    assert.ok((await page.evaluate(() => window.__portClosed)) >= 1, "the port is closed again");
    // again: the same board, one row, the alias kept
    page.once("dialog", d => d.accept("Teacher desk"));
    await page.locator("#esp-dev-rename-" + USB_ID).click();
    await page.locator("#esp-dev-add").click();
    await page.locator("#esp-add-usb").click();
    await waitResult(page, /Already in the list: Teacher desk - updated/);
    await page.locator("#esp-add-cancel").click();
    assert.equal(await rows(page).count(), 1);
    assert.equal(await page.locator("#esp-dev-name-" + USB_ID).textContent(), "Teacher desk");
    assert.deepEqual(snapshot(root), before);
    assert.deepEqual(page.errors, []);
    await page.close();
    page.proc.kill();
});

test("USB: an empty board is added and the Flash / install runtime button opens the flasher", { timeout: 120000 }, async () => {
    const page = await open({ usbRoot: usbRoot(false) });
    await openChooser(page);
    await page.locator("#esp-add-usb").click();
    await waitResult(page, /no runtime installed yet/);
    assert.ok(await page.locator("#esp-add-flash").isVisible());
    await page.locator("#esp-add-flash").click();
    await page.waitForSelector("#esp-flasher");
    assert.equal(await page.locator("#esp-dev-panel").count(), 0, "the Devices dialog made room for the flasher");
    await page.close();
    page.proc.kill();
});

test("USB: cancelling the browser's chooser is silent and leaves the list empty", { timeout: 120000 }, async () => {
    const page = await open({ usbRoot: usbRoot() });
    await page.addInitScript(() => { window.__serialCancel = true; });
    await page.evaluate(() => { window.__serialCancel = true; });
    await openChooser(page);
    await page.locator("#esp-add-usb").click();
    await waitResult(page, /Nothing chosen\./);
    assert.equal(await rows(page).count(), 0);
    assert.equal(await page.locator("#esp-add-flash").isHidden(), true);
    assert.equal(await page.evaluate(() => window.__portRequests), 1);
    await page.close();
    page.proc.kill();
});

test("Bluetooth: Add device > Bluetooth adds the board by its HELLO, without PIN and without any write to the board", { timeout: 120000 }, async () => {
    const flash = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-add-ble-"));
    const page = await open({ ble: flash });
    await openChooser(page);
    await page.locator("#esp-add-ble").click();
    await waitResult(page, /Added Fox:bit .*\(Bluetooth\)/);
    assert.match(await result(page).textContent(), /PIN is asked at the first upload/);
    await page.locator("#esp-add-cancel").click();
    assert.ok(await page.locator("#esp-dev-row-" + BLE_ID).isVisible());
    assert.equal(await page.locator("#esp-dev-pin-input").count(), 0, "no PIN dialog");
    assert.deepEqual(fs.readdirSync(flash), [], "nothing was written to the board's flash");
    assert.equal(await page.evaluate(() => window.__btRequests.length), 1);
    assert.deepEqual(page.errors, []);
    await page.close();
});

test("Bluetooth: cancelling the chooser is silent", { timeout: 120000 }, async () => {
    const page = await open({ ble: fs.mkdtempSync(path.join(os.tmpdir(), "e2e-add-ble-")) });
    await page.evaluate(() => { window.__btCancel = true; });
    await openChooser(page);
    await page.locator("#esp-add-ble").click();
    await waitResult(page, /Nothing chosen\./);
    assert.equal(await rows(page).count(), 0);
    await page.close();
});

test("WiFi: not set up opens the WiFi dialog; set up scans the channel and lists the boards", { timeout: 120000 }, async () => {
    const page = await open();
    await openChooser(page);
    await page.locator("#esp-add-mqtt").click();
    await waitResult(page, /not set up yet/);
    await page.waitForSelector("[id^=esp-wifi]", { timeout: 10000 });
    await page.close();
    const sim = await MqttSim.start([{ mac: MAC, name: "Desk 3" }]);
    sims.push(sim);
    await sim.waitPresence("espblocks/1a2b3c4d/" + MAC, true);
    const page2 = await open({ storage: {
        "espblocks.profile": JSON.stringify(PROFILE),
        "espblocks.mqtt": JSON.stringify({ url: sim.url, boardHost: "127.0.0.1", boardPort: sim.broker.tcpPort, user: "", password: "", root: "espblocks", channel: "1a2b3c4d" })
    } });
    await openChooser(page2);
    await page2.locator("#esp-add-mqtt").click();
    await waitResult(page2, /1 board found over WiFi/);
    await page2.locator("#esp-add-cancel").click();
    assert.ok(await page2.locator("#esp-dev-row-" + MAC).isVisible());
    await page2.close();
});

test("Radio: not set up opens the Radio dialog", { timeout: 120000 }, async () => {
    const page = await open({ usbRoot: usbRoot() });
    await openChooser(page);
    await page.locator("#esp-add-espnow").click();
    await waitResult(page, /not set up yet/);
    await page.close();
    page.proc.kill();
});

test("the Add device button is there with a non-empty list; the chooser fits 390 px with big buttons", { timeout: 120000 }, async () => {
    const seed = { "espblocks.devices.v1": JSON.stringify({ v: 1, selected: [], usbMap: {}, devices: [
        { id: MAC, name: "Desk 3", boardTitle: "iot:bit", lastSeen: Date.now() - 60000, transports: { mqtt: { lastSeen: Date.now() - 60000, online: false } } }] }) };
    const page = await open({ width: 390, storage: seed, usbRoot: usbRoot() });
    await clickHeader(page, "#esp-devices-button");
    await page.waitForSelector("#esp-dev-add");
    assert.ok((await page.locator("#esp-dev-add").boundingBox()).height >= 40);
    assert.ok(await noOverflow(page));
    await page.locator("#esp-dev-add").click();
    await page.waitForSelector("#esp-add-panel");
    for (const k of ["usb", "ble", "mqtt", "espnow"]) assert.ok((await page.locator("#esp-add-" + k).boundingBox()).height >= 44, k);
    assert.ok(await noOverflow(page));
    const box = await page.locator("#esp-add-panel > div").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390, "the chooser is inside the 390 px window");
    await shot(page, "239-chooser-390.png");
    await page.locator("#esp-add-usb").click();
    await waitResult(page, /Added Fox:bit/);
    await shot(page, "239-added-390.png");
    await page.locator("#esp-add-cancel").click();
    assert.equal(await rows(page).count(), 2);
    assert.ok(await noOverflow(page));
    await page.close();
    page.proc.kill();
});

test("Android Chrome without Web Serial and Bluetooth: USB (WebUSB) stays available, Bluetooth says why it is not", { timeout: 120000 }, async () => {
    const context = await browser.newContext({ userAgent: "Mozilla/5.0 (Linux; Android 13; Pad 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36", viewport: { width: 390, height: 844 }, hasTouch: true });
    const page = await context.newPage();
    await page.addInitScript(() => {
        Object.defineProperty(navigator, "serial", { value: undefined, configurable: true });
        Object.defineProperty(navigator, "bluetooth", { value: undefined, configurable: true });
        Object.defineProperty(navigator, "usb", { value: { getDevices: async () => [], requestDevice: async () => { throw Object.assign(new Error("No device selected."), { name: "NotFoundError" }); } }, configurable: true });
    });
    await page.goto(baseUrl + "/index.html", { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    await clickHeader(page, "#esp-devices-button");
    await page.locator("#esp-dev-add").tap();
    await page.waitForSelector("#esp-add-panel");
    assert.equal(await page.locator("#esp-add-usb").isEnabled(), true);
    assert.equal(await page.locator("#esp-add-ble").isEnabled(), false);
    assert.ok((await page.locator("#esp-add-hint-ble").textContent()).length > 10, "the reason is shown");
    await page.locator("#esp-add-usb").tap();
    await waitResult(page, /Nothing chosen\./);
    await context.close();
});

/** The home strip of the page (task 249): the chooser opens from the home page, where no project is open. */
const strip = page => page.locator("#esp-home-strip");

test("Home: Add device with an empty list opens the chooser, the USB board appears in the strip; cancel changes nothing", { timeout: 120000 }, async () => {
    const root = usbRoot();
    const page = await open({ usbRoot: root });
    await page.waitForSelector("#esp-home-add");
    assert.equal(await page.locator(".esp-home-device").count(), 0);
    await shot(page, "249-empty-1280.png");
    // cancelling the chooser changes nothing
    await page.locator("#esp-home-add").click();
    await page.waitForSelector("#esp-add-panel");
    await shot(page, "249-chooser-1280.png");
    await page.locator("#esp-add-cancel").click();
    await page.waitForFunction(() => !document.getElementById("esp-add-panel"));
    assert.equal(await page.locator(".esp-home-device").count(), 0);
    assert.equal(await page.evaluate(() => window.__portRequests), 0);
    // the first board: the chooser tap is the first await, so the browser chooser gets the user activation
    await page.locator("#esp-home-add").click();
    await page.locator("#esp-add-usb").click();
    await waitResult(page, /Added Fox:bit/);
    await page.locator("#esp-add-cancel").click();
    await page.waitForSelector(".esp-home-device");
    assert.equal(await page.locator(".esp-home-device").count(), 1);
    assert.equal(await page.locator(".esp-home-device").getAttribute("data-device-id"), USB_ID);
    assert.equal(await page.locator("#esp-home-empty").count(), 0);
    assert.equal(await page.locator("#esp-home-all").count(), 1);
    assert.equal(await page.locator("#esp-home-add").count(), 1);
    await shot(page, "249-with-device-1280.png");
    assert.deepEqual(page.errors, []);
    await page.close();
    page.proc.kill();
});

test("Home: the Add device button is present with devices and at 390 px (empty and with devices) nothing overflows", { timeout: 120000 }, async () => {
    const list = JSON.stringify({ v: 1, selected: [], usbMap: {}, devices: [{ id: USB_ID, name: "Desk", boardTitle: "Fox:bit", lastSeen: Date.now(), transports: { usb: { lastSeen: Date.now(), online: null } } }] });
    const empty = await open({ width: 390 });
    await empty.waitForSelector("#esp-home-add");
    assert.ok(await noOverflow(empty));
    assert.ok((await empty.locator("#esp-home-add").evaluate(b => b.getBoundingClientRect().height)) >= 44, "touch target height");
    await shot(empty, "249-empty-390.png");
    await empty.locator("#esp-home-add").click();
    await empty.waitForSelector("#esp-add-panel");
    assert.ok(await noOverflow(empty));
    await shot(empty, "249-chooser-390.png");
    assert.deepEqual(empty.errors, []);
    await empty.close();
    const full = await open({ width: 390, storage: { "espblocks.devices.v1": list } });
    await full.waitForSelector("#esp-home-strip .esp-home-device");
    assert.equal(await full.locator("#esp-home-add").count(), 1);
    assert.equal(await full.locator("#esp-home-all").count(), 1);
    assert.ok(await noOverflow(full));
    await shot(full, "249-with-device-390.png");
    // the strip is stable: one strip, still the first child of the home dialog
    assert.equal(await strip(full).count(), 1);
    assert.deepEqual(full.errors, []);
    await full.close();
});
