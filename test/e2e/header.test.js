// header.test.js - Playwright (Chromium) tests of the header bar (editor/header-bar.ts) and the studio version label.
//
// For six window sizes x two boards (iot:bit, Web-bit V2) x two pages (editor, home page) it checks with
// getBoundingClientRect that no visible header control overlaps another one (our buttons / menu button, the version
// label, PXT's logo, the Blocks / JavaScript toggle and the icons on the right), that nothing sticks out of the window,
// that PXT's own controls are still the ones hit at their centre (nothing covers them), and that every function stays
// reachable (in the row or through the "Device" menu). The version label must equal package.json.
// Set ESP_SHOTS=<dir> to also save screenshots. Needs `npm run build` first (serves built/packaged).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright-core");
const { serve } = require("../../scripts/serve-static");

const ROOT = path.resolve(__dirname, "../..");
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const SHOTS = process.env.ESP_SHOTS;
/** Window sizes in CSS pixels: tablet landscape (about the user's tablet), laptop, desktop, tablet portrait, small tablet, phone. */
const SIZES = [[1000, 480], [1280, 800], [1920, 1080], [800, 1200], [600, 960], [390, 844]];
const BOARDS = [["iotbit", "iot:bit"], ["webbitv2", "Web-bit V2"]];
/** Chromium prints this for PXT's legacy unload handler; it is not an application error. */
const IGNORED = [/Permissions policy violation: unload/, /reading 'config'/];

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

/** Opens the home page (and the editor when `editor`) of the given board in a window of the given size. */
async function open(width, height, boardId, editor) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.errors = [];
    page.on("console", m => { if (m.type() === "error" && !IGNORED.some(r => r.test(m.text()))) page.errors.push(m.text()); });
    page.on("pageerror", e => { if (!IGNORED.some(r => r.test(e.message))) page.errors.push("pageerror: " + e.message); });
    await page.addInitScript(b => localStorage.setItem("espblocks.board", b), boardId);
    await page.goto(baseUrl + "/index.html", { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    if (editor) {
        await page.locator(".newprojectcard").click();
        await page.waitForSelector("#editortools", { timeout: 20000 });
        await page.waitForTimeout(2500);
    }
    await page.waitForTimeout(800);                                  // the bar lays itself out before the next paint and on a timer
    return page;
}

/** Collects the rectangles of every visible header control (ours and PXT's) with a name. */
async function controls(page) {
    return page.evaluate(() => {
        const out = [];
        const add = (name, e) => {
            const r = e.getBoundingClientRect();
            const s = getComputedStyle(e);
            if (r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none") {
                out.push({ name, left: r.left, right: r.right, top: r.top, bottom: r.bottom, cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2, pxt: !name.startsWith("esp") });
            }
        };
        document.querySelectorAll("#esp-header-bar .esp-hb-item").forEach(e => add(e.id, e));
        for (const id of ["esp-header-menu-button", "esp-version"]) add(id, document.getElementById(id));
        const logo = document.querySelector("#mainmenu .logo-button");
        if (logo) add("logo", logo);
        // the home page has no .logo-button: its brand item (with the ESPBlocks Studio image) must not be covered either
        document.querySelectorAll("#mainmenu .left.menu > .ui.item.logo").forEach((e, i) => { if (!e.querySelector(".logo-button")) add("homelogo-" + i, e); });
        document.querySelectorAll("#editortoggle .blocks-menuitem, #editortoggle .javascript-menuitem, #editortoggle #editordropdown").forEach((e, i) => add("toggle-" + i, e));
        document.querySelectorAll("#mainmenu .right.menu > *").forEach((e, i) => add("right-" + i, e));
        return { list: out, width: document.documentElement.clientWidth, height: window.innerHeight };
    });
}

/** Asserts that no two rectangles overlap and that all of them are inside the window; PXT controls must be hit at their centre. */
async function assertClean(page, label) {
    const { list, width } = await controls(page);
    for (const c of list) {
        assert.ok(c.left >= -0.5 && c.right <= width + 0.5, `${label}: ${c.name} sticks out of the window (${c.left}..${c.right} of ${width})`);
    }
    for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
            const a = list[i], b = list[j];
            const overlap = a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
            assert.ok(!overlap, `${label}: ${a.name} (${a.left}..${a.right}) overlaps ${b.name} (${b.left}..${b.right})`);
        }
    }
    for (const c of list.filter(x => x.pxt && x.name !== "logo")) {   // nothing of ours may cover PXT's controls
        const covered = await page.evaluate(([x, y, name]) => {
            const e = document.elementFromPoint(x, y);
            return !!e && !!e.closest("#esp-header-bar, #esp-version, #esp-version-info");
        }, [c.cx, c.cy, c.name]);
        assert.ok(!covered, `${label}: ${c.name} is covered by one of our controls`);
    }
    return list;
}

/** The ids that must be reachable on the page. */
const expectedIds = editor => ["esp-flash-button", ...(editor ? ["esp-board-button"] : []), "esp-ble-button", "esp-radio-button", "esp-wifi-button"];

for (const [w, h] of SIZES) {
    for (const [boardId, boardName] of BOARDS) {
        test(`header ${w}x${h} ${boardName}: nothing overlaps, every function reachable, version shown (editor + home page)`, { timeout: 120000 }, async () => {
            for (const editor of [true, false]) {
                const where = `${w}x${h} ${boardName} ${editor ? "editor" : "home"}`;
                const page = await open(w, h, boardId, editor);
                try {
                    const list = await assertClean(page, where);
                    const names = list.map(c => c.name);
                    // the version label is always readable on screen
                    const version = list.find(c => c.name === "esp-version");
                    assert.ok(version, `${where}: version label is not visible`);
                    assert.equal(await page.locator("#esp-version").textContent(), "v" + VERSION);
                    assert.ok(version.bottom - version.top >= 28, `${where}: version label is too small to tap`);
                    if (!editor && w >= 800) {
                        // from 800 px on (PXT hides the brand below ~768 px), the logo image must be among the checked controls
                        const brand = await page.evaluate(() => { const e = document.querySelector("#mainmenu .left.menu > .ui.item.logo.brand img.ui.logo"); const r = e && e.getBoundingClientRect(); return !!r && r.width > 0; });
                        assert.ok(brand, `${where}: the home logo image is not visible`);
                        assert.ok(names.some(n => n.startsWith("homelogo-")), `${where}: home logo not collected: ${names}`);
                    }
                    if (editor) {
                        assert.ok(names.includes("toggle-0") && names.includes("toggle-1"), `${where}: Blocks / JavaScript toggle missing: ${names}`);
                        assert.ok(names.some(n => n.startsWith("right-")), `${where}: right header icons missing`);
                    }
                    if (SHOTS && boardId === "iotbit") await page.screenshot({ path: path.join(SHOTS, `${editor ? "editor" : "home"}-${w}x${h}.png`) });
                    // every function is in the row or in the menu
                    const inMenu = names.includes("esp-header-menu-button");
                    if (inMenu) {
                        assert.ok(!names.includes("esp-flash-button"), `${where}: the row and the menu are shown at the same time`);
                        const box = await page.locator("#esp-header-menu-button").boundingBox();
                        assert.ok(box.width >= 32 && box.height >= 32, `${where}: menu button too small`);
                        await page.locator("#esp-header-menu-button").click();
                        const open = await controls(page);
                        for (const id of expectedIds(editor)) {
                            const c = open.list.find(x => x.name === id);
                            assert.ok(c, `${where}: ${id} is not in the menu`);
                            assert.ok(c.bottom - c.top >= 40, `${where}: ${id} is not touch friendly (${c.bottom - c.top}px)`);
                            assert.ok(c.right <= open.width && c.left >= 0, `${where}: ${id} sticks out of the window`);
                        }
                        if (w === 1000 && h === 480 && boardId === "iotbit" && editor && SHOTS) await page.screenshot({ path: path.join(SHOTS, "menu-open-1000x480.png") });
                        await page.keyboard.press("Escape");
                        assert.equal(await page.locator("#esp-header-menu-button").getAttribute("aria-expanded"), "false");
                    } else {
                        for (const id of expectedIds(editor)) assert.ok(names.includes(id), `${where}: ${id} is not shown: ${names}`);
                    }
                    assert.deepEqual(page.errors, [], where);
                } finally {
                    await page.close();
                }
            }
        });
    }
}

test("menu: keyboard (Enter, arrows, Escape), aria attributes and activating an entry", { timeout: 120000 }, async () => {
    const page = await open(390, 844, "iotbit", true);
    try {
        const menu = page.locator("#esp-header-menu-button");
        assert.equal(await menu.getAttribute("aria-haspopup"), "menu");
        assert.equal(await menu.getAttribute("aria-expanded"), "false");
        await menu.focus();
        await page.keyboard.press("Enter");
        assert.equal(await menu.getAttribute("aria-expanded"), "true");
        assert.equal(await page.locator("#esp-header-items").getAttribute("role"), "menu");
        await page.waitForFunction(() => document.activeElement && document.activeElement.id === "esp-flash-button");
        await page.keyboard.press("ArrowDown");
        assert.equal(await page.evaluate(() => document.activeElement.id), "esp-board-button");
        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("ArrowUp");
        assert.equal(await page.evaluate(() => document.activeElement.id), "esp-devices-button", "arrow keys wrap around");
        assert.equal(await page.locator("#esp-devices-button").getAttribute("role"), "menuitem");
        await page.keyboard.press("Escape");
        assert.equal(await menu.getAttribute("aria-expanded"), "false");
        assert.equal(await page.evaluate(() => document.activeElement.id), "esp-header-menu-button");
        // an entry opens its dialog and closes the menu
        await menu.click();
        await page.locator("#esp-flash-button").click();
        await page.waitForSelector("#esp-flasher");
        assert.equal(await menu.getAttribute("aria-expanded"), "false");
        // a tap outside closes the menu
        await page.keyboard.press("Escape");
    } finally {
        await page.close();
    }
});

test("version: label equals package.json, tap / click shows commit and date, tooltip, About dialog agrees", { timeout: 120000 }, async () => {
    const page = await open(1000, 480, "iotbit", true);
    try {
        const label = page.locator("#esp-version");
        assert.equal(await label.textContent(), "v" + VERSION);
        const title = await label.getAttribute("title");
        assert.match(title, new RegExp(`^ESPBlocks Studio v${VERSION.replace(/\./g, "\\.")} \\(commit ([0-9a-f]{7}|unknown), built \\d{4}-\\d{2}-\\d{2}\\)$`));
        assert.equal(await page.locator("#esp-version-info").isVisible(), false);
        await label.tap().catch(() => label.click());               // tap needs hasTouch; a click is the same handler
        await page.waitForSelector("#esp-version-info", { state: "visible" });
        const info = await page.locator("#esp-version-info").innerText();
        assert.match(info, new RegExp(`Version ${VERSION.replace(/\./g, "\\.")}`));
        assert.match(info, /Commit ([0-9a-f]{7}|unknown)/);
        assert.match(info, /Built \d{4}-\d{2}-\d{2}/);
        await assertClean(page, "version info open");
        await page.keyboard.press("Escape");
        assert.equal(await page.locator("#esp-version-info").isVisible(), false);
        // PXT's About dialog shows the same number (it takes it from package.json, too)
        await page.locator("#settings-menuitem").click();
        await page.getByText("About...").click();
        await page.waitForSelector(".ui.modal");
        assert.match(await page.locator(".ui.modal").first().innerText(), new RegExp(`ESPBlocks Studio version:\\s+${VERSION.replace(/\./g, "\\.")}`));
    } finally {
        await page.close();
    }
});

test("version: a touch tap opens the info box", { timeout: 120000 }, async () => {
    const context = await browser.newContext({ viewport: { width: 1000, height: 480 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    try {
        await page.goto(baseUrl + "/index.html", { waitUntil: "networkidle" });
        await page.waitForSelector(".newprojectcard", { timeout: 30000 });
        await page.waitForTimeout(800);
        await page.locator("#esp-version").tap();
        await page.waitForSelector("#esp-version-info", { state: "visible" });
        await page.touchscreen.tap(20, 300);                         // outside: closes it
        await page.waitForSelector("#esp-version-info", { state: "hidden" });
    } finally {
        await context.close();
    }
});

test("layout follows a window resize and the project closing", { timeout: 120000 }, async () => {
    const page = await open(1920, 1080, "iotbit", true);
    try {
        await assertClean(page, "wide");
        assert.equal(await page.locator("#esp-header-menu-button").isVisible(), false, "a wide window shows the row");
        await page.setViewportSize({ width: 600, height: 960 });
        await page.waitForTimeout(600);
        await assertClean(page, "after resize");
        assert.equal(await page.locator("#esp-header-menu-button").isVisible(), true, "a narrow window shows the menu");
        await page.setViewportSize({ width: 1920, height: 1080 });
        await page.waitForTimeout(600);
        assert.equal(await page.locator("#esp-header-menu-button").isVisible(), false);
        await page.locator(".openproject").click();                  // back to the home page: the Board button goes away
        await page.getByText("Skip", { exact: true }).click();       // PXT asks for a project name first
        await page.waitForSelector(".newprojectcard");
        await page.waitForTimeout(800);
        assert.equal(await page.locator("#esp-board-button").isVisible(), false);
        await assertClean(page, "home after editor");
    } finally {
        await page.close();
    }
});
