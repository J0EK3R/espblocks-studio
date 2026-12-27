// mqtt.test.js - Playwright tests of the WiFi (MQTT broker) upload in the built editor.
//
// The page opens a real WebSocket to test/helpers/mini-broker.js (ws://127.0.0.1 is allowed on this http page); the board
// is the REAL board code of test/webserial/mqtt_sim.py talking plain TCP to the same broker. The setup test uses the real
// MicroPython raw REPL over a fake navigator.serial like the other e2e tests. Needs `npm run build` first.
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
const { MqttSim, PROFILE, tmpFlash } = require("../webserial/mqtt_sim");

const ROOT = path.resolve(__dirname, "../..");
const MICROPYTHON = process.env.MICROPYTHON || path.join(os.homedir(), "tools/micropython-v1.29.0/bin/micropython");
const PROGRAM = 'basic.showString("Hi")\n';
const IGNORED = [/Permissions policy violation: unload/];
const MAC = "a1b2c3d4e5f6";
const BASE = "espblocks/1a2b3c4d/" + MAC;

let server, baseUrl, browser;
const sims = [];
test.before(async () => {
    server = await serve(path.join(ROOT, "built/packaged"), 0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
});
test.after(async () => { for (const s of sims) await s.dispose(); await browser.close(); server.close(); });

/** Page-side navigator.serial wired to a MicroPython process (setup test only). */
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

/** Opens the editor. opts: storage (localStorage presets), usbRoot (attach a MicroPython REPL). */
async function openEditor(opts = {}) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.errors = [];
    page.on("console", m => { if (m.type() === "error" && !IGNORED.some(r => r.test(m.text()))) page.errors.push(m.text()); });
    page.on("pageerror", e => { if (!/reading 'config'/.test(e.message)) page.errors.push("pageerror: " + e.message); });
    if (opts.usbRoot) {
        const proc = spawn(MICROPYTHON, ["-i"], { cwd: opts.usbRoot });
        page.proc = proc;
        await page.exposeFunction("__serialWrite", bytes => { proc.stdin.write(Buffer.from(bytes)); });
        proc.stdout.on("data", d => page.evaluate(b => window.__rxPush && window.__rxPush(b), Array.from(d)).catch(() => { }));
        await page.addInitScript(`window.__espUploadRoot = ${JSON.stringify(opts.usbRoot)};`);
        await page.addInitScript(SERIAL_FAKE);
    }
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

const waitNotice = (page, re) => page.waitForFunction(r => (window.__espNotices || []).some(n => new RegExp(r).test(n)), re.source, { timeout: 90000 });
const download = page => page.locator(".download-button").first().click();

/** localStorage presets of a browser that was set up for this broker. */
function storageFor(sim, profile = PROFILE) {
    return {
        "espblocks.profile": JSON.stringify(profile), "espblocks.connection": "mqtt",
        "espblocks.mqtt": JSON.stringify({ url: sim.url, boardHost: "127.0.0.1", boardPort: sim.broker.tcpPort, user: "", password: "", root: "espblocks", channel: "1a2b3c4d" })
    };
}

test("WiFi download: program and runtime arrive over the broker, the board restarts and the console reconnects", { timeout: 240000 }, async () => {
    const flash = tmpFlash();
    const sim = await MqttSim.start([{ mac: MAC, name: "Desk 3", flash }]);
    sims.push(sim);
    await sim.waitPresence(BASE, true);
    const page = await openEditor({ storage: storageFor(sim) });
    await download(page);
    await waitNotice(page, /uploaded over WiFi/);
    assert.match(fs.readFileSync(path.join(flash, "program.py"), "utf8"), /show_string\("Hi"\)/);
    assert.ok(fs.existsSync(path.join(flash, "lib/espbits/_wifiup.py")) && fs.existsSync(path.join(flash, "lib/espbits/VERSION")));
    assert.match(await page.locator("#esp-console").textContent(), /WiFi: Desk 3 \(running\)/);
    assert.deepEqual(page.errors, []);
    await page.close();
});

test("wrong access code or no board online: Download explains it and writes nothing", { timeout: 240000 }, async () => {
    const flash = tmpFlash();
    const sim = await MqttSim.start([{ mac: MAC, name: "Desk 3", flash }]);
    sims.push(sim);
    await sim.waitPresence(BASE, true);
    const page = await openEditor({ storage: storageFor(sim, { salt: PROFILE.salt, code: "WRONGCODEWRONGCO" }) });
    await download(page);
    await waitNotice(page, /No board answered.*another access code/);
    sim.power(MAC, false);
    await sim.waitPresence(BASE, false);
    await page.evaluate(() => { window.__espNotices = []; });
    await page.close();
    const page2 = await openEditor({ storage: storageFor(sim) });
    await download(page2);
    await waitNotice(page2, /No board answered.*offline/);
    assert.ok(!fs.existsSync(path.join(flash, "program.py")));
    await page2.close();
});

test("an unreachable broker gives a clear message", { timeout: 120000 }, async () => {
    const sim = await MqttSim.start([]);
    sims.push(sim);
    const st = storageFor(sim);
    st["espblocks.mqtt"] = JSON.stringify({ ...JSON.parse(st["espblocks.mqtt"]), url: "ws://127.0.0.1:9/mqtt" });
    const page = await openEditor({ storage: st });
    await download(page);
    await waitNotice(page, /Upload failed.*broker/);
    await page.close();
});

test("setup over USB: runtime, boot files and /mqtt.json (WiFi, broker, master key, no access code) are written", { timeout: 240000 }, async () => {
    const usbRoot = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-usb-"));
    const page = await openEditor({ usbRoot });
    await clickHeader(page, "#esp-wifi-button");
    await page.locator("#esp-wifi-url").fill("wss://broker.example.net:8884/mqtt");
    await page.locator("#esp-wifi-bhost").fill("192.168.0.5");
    await page.locator("#esp-wifi-ssid").fill("MyFritz");
    await page.locator("#esp-wifi-wpass").fill("s3cret pass");
    await page.locator("#esp-wifi-name").fill("Desk 9");
    await page.locator("#esp-wifi-enable").click();
    await page.waitForFunction(() => /Enabled\./.test(document.querySelector("#esp-wifi-status").textContent), null, { timeout: 120000 });
    const cfg = JSON.parse(fs.readFileSync(path.join(usbRoot, "mqtt.json"), "utf8"));
    const code = await page.evaluate(() => JSON.parse(localStorage.getItem("espblocks.profile")).code);
    assert.equal(cfg.enabled, true);
    assert.deepEqual([cfg.board, cfg.name, cfg.ssid, cfg.password, cfg.host, cfg.port, cfg.root], ["iotbit", "Desk 9", "MyFritz", "s3cret pass", "192.168.0.5", 1883, "espblocks"]);
    assert.match(cfg.key, /^[0-9a-f]{64}$/);
    assert.match(cfg.channel, /^[0-9a-f]{8}$/);
    assert.ok(!JSON.stringify(cfg).includes(code), "the access code itself never goes to the board");
    assert.ok(fs.existsSync(path.join(usbRoot, "lib/espbits/_wifiup.py")) && fs.existsSync(path.join(usbRoot, "main.py")));
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.connection")), "mqtt");
    assert.ok(!(await page.evaluate(() => localStorage.getItem("espblocks.mqtt"))).includes("s3cret"), "the WiFi password is not kept in the browser");
    page.proc.kill();
    await page.close();
});

test("the chooser lists WiFi with its state and Web-bit V2 offers it", { timeout: 180000 }, async () => {
    const page = await openEditor({ storage: { "espblocks.board": "webbitv2", "espblocks.connection": "" }, usbRoot: fs.mkdtempSync(path.join(os.tmpdir(), "e2e-usb-")) });
    await clickHeader(page, "#esp-wifi-button");
    assert.equal(await page.locator("#esp-wifi-problem").textContent(), "");
    assert.equal(await page.locator("#esp-wifi-enable").isDisabled(), false);
    await page.locator("#esp-wifi-close").click();
    page.proc.kill();
    await page.close();
});
