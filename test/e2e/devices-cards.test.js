// devices-cards.test.js - Playwright tests of the prominent device list (task 233): the card dialog with board photos and
// transport badges, the "Devices (n)" header entry, the home strip and the project chip with its popover, at 390 / 768 / 1280 px.
//
// The registry is seeded through localStorage (no boards needed): four devices of different types plus a Bluetooth PIN, a radio
// access code and broker settings, so every badge state can be checked. Needs `npm run build` first. ESP_SHOTS = directory for
// the screenshots (device scale factor 2).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { chromium } = require("playwright-core");
const { serve } = require("../../scripts/serve-static");
const { clickHeader } = require("../helpers/header");

const ROOT = path.resolve(__dirname, "../..");
const SHOTS = process.env.ESP_SHOTS;
const A = "a1b2c3d4e5f6", B = "a1b2c3d4e5f7", C = "a1b2c3d4e5f8", D = "a1b2c3d4e5f9";
const T = (online, data) => ({ lastSeen: Date.now() - 120000, online, data });
const dev = (id, name, boardTitle, transports) => ({ id, name, boardTitle, lastSeen: Date.now() - 120000, transports });
const STORAGE = {
    "espblocks.devices.v1": JSON.stringify({ v: 1, selected: [A], usbMap: {}, devices: [
        dev(A, "Desk 3", "iot:bit", { mqtt: T(true, { channel: "1a2b3c4d", root: "espblocks" }), ble: T(null, { name: "ESPBlocks-F6F6" }), usb: T(null) }),
        dev(B, "Desk 4", "Web-bit V2", { mqtt: T(false) }),
        dev(C, "Fox", "Fox:bit", { espnow: T(null, { channel: 6 }) }),
        dev(D, "Mystery", "", { usb: T(null) })] }),
    "espblocks.ble.ESPBlocks-F6F6": "123456",
    "espblocks.profile": JSON.stringify({ salt: "0".repeat(32), code: "correct horse battery" }),
    "espblocks.mqtt": JSON.stringify({ url: "ws://127.0.0.1:1/", boardHost: "127.0.0.1", boardPort: 1883, user: "", password: "", root: "espblocks", channel: "1a2b3c4d" })
};

let server, baseUrl, browser;
test.before(async () => {
    server = await serve(path.join(ROOT, "built/packaged"), 0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
});
test.after(async () => { await browser.close(); server.close(); });

/** Opens the home page with the seeded storage. */
async function home(width, storage = STORAGE, extra = {}) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 2 });
    page.errors = [];
    page.on("pageerror", e => { if (!/reading 'config'/.test(e.message)) page.errors.push(e.message); });
    await page.addInitScript(s => { if (!sessionStorage.getItem("seeded")) { for (const k in s) localStorage.setItem(k, s[k]); sessionStorage.setItem("seeded", "1"); } }, storage);
    if (extra.dark) await page.addInitScript(() => localStorage.setItem("espblocks/user-pref:colorThemeIds", JSON.stringify({ espblocks: "pxt-high-contrast" })));
    await page.goto(baseUrl + "/index.html", { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    return page;
}

/** Opens a new project from the home page. */
async function openProject(page) {
    await page.locator(".newprojectcard").click();
    await page.waitForSelector("#editortools", { timeout: 20000 });
    await page.waitForTimeout(1500);
}

const shot = (page, name) => SHOTS ? page.screenshot({ path: path.join(SHOTS, name) }) : Promise.resolve();
/** True when nothing of the page is wider than the window. */
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test("home strip shows the devices with photo and badges and the Add device button; compact strip without devices", async () => {
    const page = await home(1280);
    await page.waitForSelector("#esp-home-strip");
    assert.equal(await page.locator(".esp-home-device").count(), 4);
    assert.ok(await page.locator("#esp-home-strip img").first().evaluate(i => i.complete && i.naturalWidth > 0), "board photo loads");
    assert.equal(await page.locator("#esp-home-strip .esp-badge").first().isVisible(), true);
    await shot(page, "home-strip-1280.png");
    assert.equal(await page.locator("#esp-home-add").textContent(), "Add device");
    await page.locator("#esp-home-all").click();
    await page.waitForSelector("#esp-dev-panel");
    assert.deepEqual(page.errors, []);
    await page.close();
    // without devices the strip stays: a short line and the Add device button, no cards, no "All devices"
    const empty = await home(1280, {});
    await empty.waitForSelector("#esp-home-strip");
    assert.equal(await empty.locator("#esp-home-add").count(), 1);
    assert.equal(await empty.locator("#esp-home-empty").count(), 1);
    assert.equal(await empty.locator(".esp-home-device").count(), 0);
    assert.equal(await empty.locator("#esp-home-all").count(), 0);
    await empty.close();
});

for (const width of [390, 768, 1280]) {
    test(`device dialog at ${width} px: cards with own photos, board type, badges by state, no BLE on the Web-bit V2, placeholder for an unknown board`, async () => {
        const page = await home(width);
        await clickHeader(page, "#esp-devices-button");
        await page.waitForSelector("#esp-dev-row-" + A);
        assert.match(await page.locator("#esp-devices-button").textContent(), /Devices \(4\)/);
        assert.equal(await page.locator("#esp-dev-table.esp-dev-grid").count(), 1, "cards view is the default");
        for (const id of [A, B, C]) {
            const img = page.locator(`#esp-dev-row-${id} img`);
            await img.waitFor();
            assert.ok(await img.evaluate(i => i.complete && i.naturalWidth > 0), id + " photo");
        }
        assert.equal(await page.locator(`#esp-dev-row-${D} svg`).count(), 1, "placeholder for the unknown board");
        assert.equal(await page.locator(`#esp-dev-badge-ble-${B}`).count(), 0, "no Bluetooth badge on the Web-bit V2");
        assert.equal(await page.locator(`#esp-dev-badge-ble-${A}`).getAttribute("data-state"), "configured");
        assert.equal(await page.locator(`#esp-dev-badge-usb-${B}`).getAttribute("data-state"), "none");
        assert.equal(await page.locator(`#esp-dev-badge-espnow-${C}`).getAttribute("data-state"), "configured");
        assert.match(await page.locator(`#esp-dev-badge-mqtt-${B}`).getAttribute("aria-label"), /WiFi: set up, not reachable now/);
        assert.match(await page.locator(`#esp-dev-row-${A}`).textContent(), /Desk 3.*iot:bit/);
        assert.ok(await noOverflow(page), "no horizontal overflow");
        await page.waitForTimeout(600);
        await shot(page, `devices-dialog-${width}.png`);
        assert.deepEqual(page.errors, []);
        await page.close();
    });
}

test("view mode: list view is remembered over a reload; badge click pins a transport; a not set up badge opens its setup", async () => {
    const page = await home(1280);
    await clickHeader(page, "#esp-devices-button");
    await page.waitForSelector("#esp-dev-row-" + A);
    await page.locator("#esp-dev-view").click();
    assert.equal(await page.locator("#esp-dev-table.esp-dev-list").count(), 1);
    await page.locator("#esp-dev-view").click();
    await page.locator("#esp-dev-view").click();                  // list again
    await page.locator(`#esp-dev-badge-ble-${A}`).click();       // pins Bluetooth for this board
    await page.waitForFunction(a => JSON.parse(localStorage.getItem("espblocks.devices.v1")).devices.find(d => d.id === a).preferred === "ble", A);
    assert.ok((await page.locator(`#esp-dev-badge-ble-${A}`).getAttribute("class")).includes("esp-badge-preferred"));
    assert.equal(await page.locator(`#esp-dev-badge-espnow-${A}`).getAttribute("data-state"), "none");
    await page.locator(`#esp-dev-badge-espnow-${A}`).click();    // radio never used with this board: the radio setup opens
    await page.waitForSelector("#esp-radio", { timeout: 5000 });
    await page.locator("#esp-radio button", { hasText: /close|cancel/i }).first().click().catch(() => { });
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.devices.view")), "list");
    await page.close();
});

for (const width of [390, 1280]) {
    test(`project chip at ${width} px: photo and badges of the target, popover with Open Devices and Clear target`, async () => {
        const page = await home(width);
        await openProject(page);
        await page.waitForSelector("#esp-target-chip", { state: "attached" });
        const chipText = () => page.locator("#esp-target-chip").textContent();
        assert.match(await chipText(), /Desk 3/);
        await clickHeader(page, "#esp-target-chip");
        await page.waitForSelector("#esp-device-popover");
        assert.equal(await page.locator("#esp-pop-badge-mqtt").getAttribute("data-state"), "configured");   // stored online states are forgotten on load
        assert.equal(await page.locator("#esp-device-popover img").evaluate(i => i.complete && i.naturalWidth > 0), true);
        const box = await page.locator("#esp-device-popover").boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width + 1, "popover inside the window");
        await shot(page, `project-chip-${width}.png`);
        await page.locator("#esp-pop-devices").click();
        await page.waitForSelector("#esp-dev-panel");
        await page.locator("#esp-dev-close").click();
        await clickHeader(page, "#esp-target-chip");
        await page.locator("#esp-pop-clear").click();
        await page.waitForFunction(() => document.querySelector("#esp-target-chip").hidden || document.querySelector("#esp-target-chip").offsetParent === null);
        assert.deepEqual(page.errors, []);
        await page.close();
    });
}

/** Storage of STORAGE without a selected upload target (the registry holds the same devices). */
const NO_TARGET = { ...STORAGE, "espblocks.devices.v1": JSON.stringify({ ...JSON.parse(STORAGE["espblocks.devices.v1"]), selected: [] }) };

test("without a target there is no chip, and the high contrast theme keeps the badges readable", async () => {
    // no target selected: the header bar hides the chip (`hidden`) on its first layout pass; wait for that pass, then check
    const page = await home(1280, NO_TARGET, { dark: true });
    await page.waitForFunction(() => { const c = document.querySelector("#esp-target-chip"); return c && c.hidden; });
    assert.equal(await page.locator("#esp-target-chip").isVisible(), false);
    await clickHeader(page, "#esp-devices-button");
    await page.waitForSelector("#esp-dev-row-" + A);
    // read the colours from whatever badge element is attached right now: the panel redraws its rows when the first refresh
    // ends, and a style read from a replaced (detached) element comes back empty
    const colours = await page.waitForFunction(id => {
        const e = document.getElementById(id);
        if (!e || !e.isConnected) return null;
        const s = getComputedStyle(e);
        return s.backgroundColor && s.color ? [s.backgroundColor, s.color] : null;
    }, `esp-dev-badge-mqtt-${A}`);
    const [bg, fg] = await colours.jsonValue();
    assert.ok(bg && fg, "the badge has colours");
    assert.notEqual(bg, fg);
    await page.close();
});

test("with a target the header bar offers the chip (control of the test above: the chip is not hidden by the page itself)", async () => {
    const page = await home(1280, STORAGE);
    await page.waitForSelector("#esp-target-chip", { state: "attached" });
    await page.waitForFunction(() => !document.querySelector("#esp-target-chip").hidden);
    assert.match(await page.locator("#esp-target-chip").textContent(), /Desk 3/);
    await page.close();
});

/**
 * Task 249b: the gap between the My devices strip and the first control of "My Projects" (Search). PXT reserves the header
 * height as padding of the home tab and the strip adds it to its margin as well: the space used to be counted twice (~110 px).
 * Measured between attached elements after the layout has settled (waitForFunction, no sleeps).
 */
const gapOf = page => page.evaluate(() => {
    const s = document.getElementById("esp-home-strip"), b = document.querySelector(".home-search-btn"), m = document.getElementById("mainmenu");
    if (!s || !b || !m) return null;
    return { gap: Math.round(b.getBoundingClientRect().top - s.getBoundingClientRect().bottom), stripTop: Math.round(s.getBoundingClientRect().top), menuBottom: Math.round(m.getBoundingClientRect().bottom) };
});

for (const width of [390, 768, 1280]) {
    for (const dark of [false, true]) {
        for (const [label, storage] of [["with devices", STORAGE], ["empty list", {}]]) {
            test(`home: the gap below the My devices strip is small at ${width} px, ${dark ? "high contrast" : "default"} theme, ${label}`, async () => {
                const page = await home(width, storage, { dark });
                try {
                    await page.waitForSelector("#esp-home-strip .esp-home-device, #esp-home-empty", { state: "attached" });
                    assert.equal(await page.evaluate(() => document.body.classList.contains("high-contrast")), dark, "the theme is really switched");
                    // wait until the layout is settled: the gap exists and is no longer the doubled header height
                    await page.waitForFunction(() => {
                        const s = document.getElementById("esp-home-strip"), b = document.querySelector(".home-search-btn");
                        return !!s && !!b && b.getBoundingClientRect().top - s.getBoundingClientRect().bottom < 60;
                    }, null, { timeout: 15000 }).catch(() => { });
                    const m = await gapOf(page);
                    assert.ok(m, "strip, Search button and header are attached");
                    await shot(page, `249b-${dark ? "hc" : "default"}-${label.replace(" ", "-")}-${width}.png`);
                    assert.ok(m.gap >= 12 && m.gap <= 24, `gap ${m.gap} px`);
                    assert.ok(m.stripTop >= m.menuBottom, `strip (${m.stripTop}) is not under the header (${m.menuBottom})`);
                    assert.ok(await noOverflow(page));
                    assert.deepEqual(page.errors, []);
                } finally { await page.close(); }
            });
        }
    }
}
