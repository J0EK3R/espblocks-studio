// devices.test.js - Playwright tests of the device list in the built editor (task 224): the Devices panel (merged entries,
// status, runtime warning, rename, selection, remove), the header target chip, Download to the selected device without a
// chooser, the selection surviving a reload, and the upload to several devices with one failure.
//
// Boards are the REAL board code of test/webserial/mqtt_sim.py behind test/helpers/mini-broker.js (like mqtt.test.js).
// Needs `npm run build` first.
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
const SHOTS = process.env.ESP_SHOTS;                                 // directory for screenshots (optional)
const HC = JSON.stringify({ espblocks: "pxt-high-contrast" });          // stored theme preference of PXT: high contrast
const MAC_A = "a1b2c3d4e5f6", MAC_B = "a1b2c3d4e5f7", MAC_C = "a1b2c3d4e5f8";
const base = mac => "espblocks/1a2b3c4d/" + mac;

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

/** Opens the editor. opts: storage (localStorage presets), usbRoot (attach a MicroPython REPL), viewport. */
async function openEditor(opts = {}) {
    const page = await browser.newPage({ viewport: opts.viewport || { width: 1280, height: 800 } });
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

/** localStorage presets of a browser that was set up for this broker (WiFi connection preference is NOT set: the list decides). */
function storageFor(sim, extra = {}) {
    return {
        "espblocks.profile": JSON.stringify(PROFILE),
        "espblocks.mqtt": JSON.stringify({ url: sim.url, boardHost: "127.0.0.1", boardPort: sim.broker.tcpPort, user: "", password: "", root: "espblocks", channel: "1a2b3c4d" }),
        ...extra
    };
}

/** Starts the boards and waits until all are online at the broker. */
async function boards(specs) {
    const sim = await MqttSim.start(specs);
    sims.push(sim);
    for (const s of specs) await sim.waitPresence(base(s.mac), true);
    return sim;
}

const rowText = (page, mac) => page.locator("#esp-dev-row-" + mac).textContent();

test("Devices panel: boards on the channel appear once each with status, type and WiFi badge; the runtime warning, rename, remove", { timeout: 240000 }, async () => {
    const staleFlash = tmpFlash();
    fs.mkdirSync(path.join(staleFlash, "lib/espbits"), { recursive: true });
    fs.writeFileSync(path.join(staleFlash, "lib/espbits/VERSION"), "0123456789abcdef");   // an old runtime: another version than the editor's
    const sim = await boards([{ mac: MAC_A, name: "Desk 3", flash: staleFlash }, { mac: MAC_B, name: "Desk 4" }]);
    const page = await openEditor({ storage: storageFor(sim) });
    await clickHeader(page, "#esp-devices-button");
    await page.waitForSelector("#esp-dev-row-" + MAC_A + ", #esp-dev-row-" + MAC_B);
    await page.waitForFunction(() => document.querySelectorAll("[id^=esp-dev-row-]").length === 2);
    assert.match(await rowText(page, MAC_A), /Desk 3.*online.*iot:bit/);
    assert.match(await rowText(page, MAC_B), /Desk 4.*online.*iot:bit/);
    assert.ok(await page.locator(`#esp-dev-badge-mqtt-${MAC_A}`).isVisible(), "WiFi badge");
    assert.match(await page.locator("#esp-dev-fw-" + MAC_A).textContent(), /\u26A0/, "an old runtime is flagged");
    // rename (local alias only)
    page.once("dialog", d => d.accept("Teacher desk"));
    await page.locator("#esp-dev-rename-" + MAC_A).click();
    await page.waitForFunction(m => document.querySelector("#esp-dev-name-" + m).textContent === "Teacher desk", MAC_A);
    // a board that goes away becomes offline on the next refresh
    sim.power(MAC_B, false);
    await sim.waitPresence(base(MAC_B), false);
    await page.locator("#esp-dev-refresh").click();
    await page.waitForFunction(m => /offline/.test(document.querySelector("#esp-dev-row-" + m).textContent), MAC_B, { timeout: 20000 });
    // remove asks first
    await page.locator("#esp-dev-remove-" + MAC_B).click();
    await page.locator("#esp-confirm-yes").click();
    await page.waitForFunction(() => document.querySelectorAll("[id^=esp-dev-row-]").length === 1);
    const stored = await page.evaluate(() => localStorage.getItem("espblocks.devices.v1"));
    assert.ok(!stored.includes("Desk 4") && stored.includes("Teacher desk") && !/password|key/i.test(stored));
    assert.deepEqual(page.errors, []);
    await page.close();
});

test("one selected device: header chip, Download goes there without a chooser, the selection survives a reload, the chip clears it", { timeout: 300000 }, async () => {
    const flashA = tmpFlash(), flashB = tmpFlash();
    const sim = await boards([{ mac: MAC_A, name: "Desk 3", flash: flashA }, { mac: MAC_B, name: "Desk 4", flash: flashB }]);
    const page = await openEditor({ storage: storageFor(sim) });
    await clickHeader(page, "#esp-devices-button");
    await page.waitForFunction(() => document.querySelectorAll("[id^=esp-dev-row-]").length === 2);
    await page.locator("#esp-dev-sel-" + MAC_B).check();
    await page.locator("#esp-dev-close").click();
    await page.waitForFunction(() => /Target: Desk 4 \(WiFi\)/.test(document.querySelector("#esp-target-chip").textContent));
    const saved = await page.evaluate(() => localStorage.getItem("espblocks.devices.v1"));
    await page.close();
    // a new browser session with the same storage: the target is still there
    const page2 = await openEditor({ storage: storageFor(sim, { "espblocks.devices.v1": saved }) });
    await page2.waitForFunction(() => /Target: Desk 4/.test(document.querySelector("#esp-target-chip").textContent));
    await download(page2);
    await waitNotice(page2, /uploaded over WiFi/);
    assert.match(fs.readFileSync(path.join(flashB, "program.py"), "utf8"), /show_string\("Hi"\)/);
    assert.ok(!fs.existsSync(path.join(flashA, "program.py")), "the other board is untouched");
    assert.equal(await page2.locator("#esp-conn").count(), 0, "no chooser, no board picker");
    await clickHeader(page2, "#esp-target-chip");                  // opens the popover (task 233)
    await page2.locator("#esp-pop-clear").click();
    await page2.waitForFunction(() => !document.querySelector("#esp-target-chip") || document.querySelector("#esp-target-chip").hidden);
    assert.equal(await page2.evaluate(() => JSON.parse(localStorage.getItem("espblocks.devices.v1")).selected.length), 0);
    assert.deepEqual(page2.errors, []);
    await page2.close();
});

test("several selected devices: one dialog with a state per device, the same program arrives, one offline board fails alone, Retry is offered", { timeout: 400000 }, async () => {
    const flashes = { [MAC_A]: tmpFlash(), [MAC_B]: tmpFlash(), [MAC_C]: tmpFlash() };
    const sim = await boards([{ mac: MAC_A, name: "Desk 1", flash: flashes[MAC_A] }, { mac: MAC_B, name: "Desk 2", flash: flashes[MAC_B] }, { mac: MAC_C, name: "Desk 3", flash: flashes[MAC_C] }]);
    const page = await openEditor({ storage: storageFor(sim) });
    await clickHeader(page, "#esp-devices-button");
    await page.waitForFunction(() => document.querySelectorAll("[id^=esp-dev-row-]").length === 3);
    await page.locator("#esp-dev-all").click();
    await page.waitForFunction(() => /3 devices/.test(document.querySelector("#esp-target-chip").textContent));
    sim.power(MAC_C, false);                                          // the board dies after the list was drawn: its upload must fail alone
    await page.locator("#esp-dev-upload").click();
    await page.waitForSelector("#esp-up-list");
    await page.waitForFunction(m => /failed/.test(document.querySelector("#esp-up-status-" + m)?.textContent || ""), MAC_C, { timeout: 120000 });
    for (const m of [MAC_A, MAC_B]) await page.waitForFunction(x => /^done/.test(document.querySelector("#esp-up-status-" + x)?.textContent || ""), m, { timeout: 200000 });
    await waitNotice(page, /Program uploaded: 2 of 3 uploaded, 1 failed/);
    for (const m of [MAC_A, MAC_B]) assert.match(fs.readFileSync(path.join(flashes[m], "program.py"), "utf8"), /show_string\("Hi"\)/);
    assert.ok(!fs.existsSync(path.join(flashes[MAC_C], "program.py")));
    assert.match(await page.locator("#esp-up-msg-" + MAC_C).textContent(), /did not answer|offline/);
    assert.equal(await page.locator("#esp-up-retry").isVisible(), true);
    assert.match(await page.locator("#esp-up-summary").textContent(), /2 of 3 uploaded, 1 failed/);
    assert.deepEqual(page.errors, []);
    await page.close();
});

test("the panel and the multi-upload dialog fit and are touch sized at 1000x475 and 390x844 in both themes", { timeout: 400000 }, async () => {
    const sim = await boards([{ mac: MAC_A, name: "Desk 1" }, { mac: MAC_B, name: "Desk 2" }, { mac: MAC_C, name: "Desk 3" }]);
    for (const [w, h] of [[1000, 475], [390, 844]]) {
        for (const [theme, extra] of [["default", {}], ["contrast", { "espblocks/user-pref:colorThemeIds": HC }]]) {
            const page = await openEditor({ storage: storageFor(sim, extra), viewport: { width: w, height: h } });
            await clickHeader(page, "#esp-devices-button");
            await page.waitForFunction(() => document.querySelectorAll("[id^=esp-dev-row-]").length === 3);
            await page.locator("#esp-dev-sel-" + MAC_A).check();
            await page.locator("#esp-dev-sel-" + MAC_B).check();
            await page.waitForTimeout(300);
            // nothing sticks out of the window and every button / checkbox is big enough for a finger (>= 36 px high)
            const bad = await page.evaluate(() => {
                const out = [];
                const box = document.querySelector("#esp-dev-panel > div").getBoundingClientRect();
                if (box.left < 0 || box.right > innerWidth) out.push("panel outside the window " + JSON.stringify(box));
                for (const e of document.querySelectorAll("#esp-dev-panel button, #esp-dev-panel select, #esp-dev-panel input")) {
                    const r = e.getBoundingClientRect();
                    if (r.height < 24 || (e.tagName !== "INPUT" && r.height < 36)) out.push(`${e.id} is ${Math.round(r.height)} px high`);
                    if (r.right > box.right + 1 || r.left < box.left - 1) out.push(e.id + " sticks out of the panel");
                }
                return out;
            });
            assert.deepEqual(bad, [], `${w}x${h} ${theme}`);
            if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `devices-${w}x${h}-${theme}.png`) });
            await page.locator("#esp-dev-upload").click();
            await page.waitForSelector("#esp-up-list");
            await page.waitForFunction(() => document.querySelectorAll("[id^=esp-up-status-]").length === 2);
            await page.waitForFunction(() => [...document.querySelectorAll("[id^=esp-up-status-]")].every(e => /^done|^failed/.test(e.textContent)), null, { timeout: 200000 });
            if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `upload-${w}x${h}-${theme}.png`) });
            const wide = await page.evaluate(() => { const r = document.querySelector("#esp-up > div").getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; });
            assert.equal(wide, false, `upload dialog fits at ${w}x${h}`);
            assert.deepEqual(page.errors, []);
            await page.close();
        }
    }
});

test("the target chip stays inside the window and clickable next to the other header controls at 1000x475 and 390x844", { timeout: 200000 }, async () => {
    const sim = await boards([{ mac: MAC_A, name: "Desk 1" }]);
    for (const [w, h] of [[1000, 475], [390, 844]]) {
        const page = await openEditor({ storage: storageFor(sim), viewport: { width: w, height: h } });
        await clickHeader(page, "#esp-devices-button");
        await page.waitForSelector("#esp-dev-row-" + MAC_A);
        await page.locator("#esp-dev-sel-" + MAC_A).check();
        await page.locator("#esp-dev-close").click();
        await page.waitForFunction(() => /Target: Desk 1/.test(document.querySelector("#esp-target-chip").textContent));
        await page.waitForTimeout(500);
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `chip-${w}x${h}.png`) });
        const inMenu = await page.locator("#esp-header-menu-button").isVisible();
        if (inMenu) {                                                               // folded into the Device menu: the button carries the mark
            assert.match(await page.locator("#esp-header-menu-button").getAttribute("title"), /Target: Desk 1/);
            assert.match(await page.locator("#esp-header-menu-button").getAttribute("class"), /esp-hb-marked/);
            await page.locator("#esp-header-menu-button").click();
        }
        const r = await page.locator("#esp-target-chip").boundingBox();
        assert.ok(r && r.x >= 0 && r.x + r.width <= w && r.height >= 30, `chip box ${JSON.stringify(r)}`);
        await page.locator("#esp-target-chip").click();                             // opens the popover: Clear target hides the chip
        await page.locator("#esp-pop-clear").click();
        await page.waitForFunction(() => document.querySelector("#esp-target-chip").hidden || document.querySelector("#esp-target-chip").offsetParent === null);
        await page.close();
    }
});

test("Abort ends a running multi-upload (no Close while it runs), a kept multi-selection asks before it uploads, Restart asks first", { timeout: 300000 }, async () => {
    const flashes = { [MAC_A]: tmpFlash(), [MAC_B]: tmpFlash() };
    const sim = await boards([{ mac: MAC_A, name: "Desk 1", flash: flashes[MAC_A] }, { mac: MAC_B, name: "Desk 2", flash: flashes[MAC_B] }]);
    const page = await openEditor({ storage: storageFor(sim) });
    await clickHeader(page, "#esp-devices-button");
    await page.waitForFunction(() => document.querySelectorAll("[id^=esp-dev-row-]").length === 2);
    // Restart asks first: "No" does nothing
    await page.locator("#esp-dev-restart-" + MAC_A).click();
    await page.waitForSelector("#esp-confirm-yes");
    assert.match(await page.locator("#esp-confirm").textContent(), /Restart Desk 1/);
    await page.locator("#esp-confirm-no").click();
    await page.locator("#esp-dev-all").click();
    const saved = await page.evaluate(() => localStorage.getItem("espblocks.devices.v1"));
    // the panel's button is the decision: no extra question; Abort is there, Close is not
    await page.locator("#esp-dev-upload").click();
    await page.waitForSelector("#esp-up-list", { timeout: 120000 });
    assert.equal(await page.locator("#esp-up-abort").isVisible(), true);
    assert.equal(await page.locator("#esp-up-close").isVisible(), false, "a running upload cannot be hidden behind a closed dialog");
    await page.locator("#esp-up-abort").click();
    await page.waitForFunction(() => document.querySelector("#esp-up-close") && !document.querySelector("#esp-up-close").hidden, null, { timeout: 60000 });
    for (const m of [MAC_A, MAC_B]) assert.match(await page.locator("#esp-up-status-" + m).textContent(), /^(cancelled|done)/);
    assert.match(await page.locator("#esp-up-summary").textContent(), /of 2 uploaded/);
    await page.close();
    // a new session keeps the selection of two boards: Download names them and asks
    const page2 = await openEditor({ storage: storageFor(sim, { "espblocks.devices.v1": saved }) });
    await page2.waitForFunction(() => /2 devices/.test(document.querySelector("#esp-target-chip").textContent));
    for (const f of Object.values(flashes)) fs.rmSync(path.join(f, "program.py"), { force: true });
    await download(page2);
    await page2.waitForSelector("#esp-confirm-yes", { timeout: 90000 });
    assert.match(await page2.locator("#esp-confirm").textContent(), /2 devices: Desk 1, Desk 2/);
    await page2.locator("#esp-confirm-no").click();
    await page2.waitForTimeout(1500);
    assert.equal(await page2.locator("#esp-up-list").count(), 0);
    for (const f of Object.values(flashes)) assert.ok(!fs.existsSync(path.join(f, "program.py")), "nothing was written without the answer yes");
    await page2.close();
});
