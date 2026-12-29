// carddetails.test.js - Playwright (Chromium) tests of the links on PXT's cards (editor/board-cards.ts):
//   - the "Details" link on every board card of "Choose your hardware" (page docs/boards/<id>.md on GitHub),
//   - the corrected "Learn More" link of the bundled extension cards in the Extensions dialog (docs/extensions/<name>.md).
// Board links: one per card, >= 44 px, inside the card and clear of picture and text at three window sizes, in both themes; mouse,
// keyboard and touch open the page in a new tab WITHOUT choosing the board or closing the dialog. Extension links: no `/reference/`
// left, also after a search; a click opens the page and does not add the extension.
// GitHub is never contacted: the requests of the new tabs are answered by the test. Needs `npm run build` (and `build:pages` for the
// sub-path variant) first; set ESP_SHOTS=<dir> to save screenshots.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright-core");
const { serve } = require("../../scripts/serve-static");

const ROOT = path.resolve(__dirname, "../..");
const PACKAGED = path.join(ROOT, "built/packaged");
const SHOTS = process.env.ESP_SHOTS;
const SUBPATH = "/espblocks-studio";
const BASE = "https://github.com/J0EK3R/espblocks-studio/blob/main/docs/";
const KEY_THEME = "espblocks/user-pref:colorThemeIds";
const HC = "pxt-high-contrast";
const SIZES = [[1000, 475], [1920, 1080], [390, 844]];
/** Card title and board id of the four boards. */
const BOARDS = [["Board for iot:bit", "iotbit"], ["Board for Matrix-bit", "matrixbit"], ["Board for Web-bit V2", "webbitv2"], ["Board for Fox:bit", "foxbit"]];
const VARIANTS = [["root build", PACKAGED, ""], ["pages build", path.join(PACKAGED, SUBPATH.slice(1)), SUBPATH]]
    .filter(([, dir]) => fs.existsSync(path.join(dir, "index.html")));
const IGNORED = [/Permissions policy violation: unload/, /reading 'config'/];

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser.close(); });

/** Opens the editor of a variant in a fresh context; GitHub requests (new tabs) are answered locally and counted in `context.hits`. */
async function openEditor(baseUrl, prefix, width, height, { hc = false, touch = false } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch });
    context.hits = [];
    await context.route("https://github.com/**", route => { context.hits.push(route.request().url()); return route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>docs</body></html>" }); });
    if (hc) await context.addInitScript(([k, v]) => localStorage.setItem(k, v), [KEY_THEME, JSON.stringify({ espblocks: HC })]);
    const page = await context.newPage();
    page.errors = [];
    page.on("pageerror", e => { if (!IGNORED.some(r => r.test(e.message))) page.errors.push("pageerror: " + e.message); });
    await page.goto(`${baseUrl}${prefix}/index.html`, { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    await page.locator(".newprojectcard").click();
    await page.waitForSelector("#editortools", { timeout: 20000 });
    await page.waitForTimeout(1500);
    return page;
}

/** Opens "Choose your hardware" (the menu first on small windows). */
async function openBoardDialog(page) {
    if (await page.locator("#esp-header-menu-button").isVisible()) await page.locator("#esp-header-menu-button").click();
    await page.locator("#esp-board-button").click();
    await page.waitForSelector(".hardwaredialog .ui.card");
}

/** Opens the Extensions dialog from the toolbox. */
async function openExtensions(page) {
    await page.locator('.blocklyTreeRow[data-ns="advancedcollapsed"]').click().catch(() => { });
    await page.locator('.blocklyTreeRow[data-ns="addpackage"]').click();
    await page.waitForSelector(".common-extension-card");
}

/** Relative luminance of a CSS colour string "rgb(r, g, b)" / "rgba(...)". */
function luminance(css) {
    const [r, g, b] = css.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio of two CSS colours (WCAG formula). */
function contrast(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

test("there is a build to test", () => { assert.ok(VARIANTS.length > 0, "run npm run build (or build:pages) first"); });

for (const [label, dir, prefix] of VARIANTS) {
    for (const [width, height] of SIZES) {
        for (const hc of [false, true]) {
            test(`${label}, ${width}x${height}${hc ? ", high contrast" : ""}: every board card has one readable Details link inside the card`, { timeout: 150000 }, async () => {
                const server = await serve(dir, 0, prefix);
                const page = await openEditor(`http://127.0.0.1:${server.address().port}`, prefix, width, height, { hc });
                try {
                    await openBoardDialog(page);
                    assert.equal(await page.locator(".hardwaredialog .ui.card").count(), BOARDS.length);
                    for (const [title, id] of BOARDS) {
                        const card = page.locator(".hardwaredialog .ui.card", { hasText: title });
                        await card.scrollIntoViewIfNeeded();
                        await page.waitForTimeout(300);
                        assert.equal(await card.locator("a.esp-board-details").count(), 1, `${title}: exactly one Details link`);
                        const info = await card.evaluate(el => {
                            const a = el.querySelector("a.esp-board-details"), box = e => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width, h: b.height }; };
                            const style = getComputedStyle(a);
                            return { href: a.href, target: a.target, rel: a.rel, label: a.getAttribute("aria-label"), text: a.textContent, link: box(a), card: box(el),
                                image: box(el.querySelector(".cardimage")), name: box(el.querySelector(".header")), description: box(el.querySelector(".description")),
                                color: style.color, background: style.backgroundColor, visible: style.visibility !== "hidden" && style.display !== "none" };
                        });
                        const where = `${label} ${width}x${height}${hc ? " hc" : ""} ${title}`;
                        assert.equal(info.href, `${BASE}boards/${id}.md`, where);
                        assert.equal(info.target, "_blank");
                        assert.match(info.rel, /noopener/);
                        assert.equal(info.text, "Details");
                        assert.equal(info.label, `Details for ${title}`);
                        assert.ok(info.visible && info.link.w >= 44 && info.link.h >= 44, `${where}: touch target ${info.link.w}x${info.link.h}`);
                        assert.ok(info.link.left >= info.card.left - 1 && info.link.right <= info.card.right + 1 && info.link.bottom <= info.card.bottom + 1, `${where}: link outside the card`);
                        for (const part of [info.image, info.name, info.description]) {
                            const apart = info.link.top >= part.bottom - 1 || info.link.bottom <= part.top + 1 || info.link.left >= part.right - 1 || info.link.right <= part.left + 1;
                            assert.ok(apart, `${where}: link overlaps picture or text`);
                        }
                        assert.ok(contrast(info.color, info.background) >= 4.5, `${where}: contrast ${contrast(info.color, info.background).toFixed(2)}`);
                        assert.ok(info.card.right <= width && info.card.left >= 0, `${where}: card outside the window`);
                    }
                    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `details-${prefix ? "pages" : "root"}-${width}${hc ? "-hc" : ""}.png`) });
                    assert.deepEqual(page.errors, []);
                } finally { await page.context().close(); server.close(); }
            });
        }
    }
}

for (const [label, dir, prefix] of VARIANTS.slice(0, 1)) {
    for (const how of ["mouse", "keyboard", "touch"]) {
        test(`${label}: ${how} opens the page in a new tab and neither selects the board nor closes the dialog`, { timeout: 150000 }, async () => {
            const server = await serve(dir, 0, prefix);
            const page = await openEditor(`http://127.0.0.1:${server.address().port}`, prefix, 1000, 475, { touch: how === "touch" });
            try {
                const before = (await page.locator("#esp-board-button").textContent()).trim();
                await openBoardDialog(page);
                const card = page.locator(".hardwaredialog .ui.card", { hasText: "Board for Fox:bit" });
                await card.scrollIntoViewIfNeeded();
                const link = card.locator("a.esp-board-details");
                const popup = page.context().waitForEvent("page");
                if (how === "mouse") await link.click();
                else if (how === "touch") await link.tap();
                else {
                    await card.focus();
                    // Tab from the card reaches the link; the card itself must not be chosen on the way
                    for (let i = 0; i < 6 && !(await link.evaluate(a => a === document.activeElement)); i++) await page.keyboard.press("Tab");
                    assert.ok(await link.evaluate(a => a === document.activeElement), "Tab reaches the Details link");
                    await page.keyboard.press("Enter");
                }
                const tab = await popup;
                await tab.waitForLoadState();
                assert.equal(tab.url(), `${BASE}boards/foxbit.md`);
                assert.ok(await page.locator(".hardwaredialog .ui.card").first().isVisible(), "dialog stays open");
                assert.equal((await page.locator("#esp-board-button").textContent()).trim(), before, "board unchanged");
                assert.equal(page.context().hits.length, 1);
                await tab.close();
            } finally { await page.context().close(); server.close(); }
        });
    }

    test(`${label}: a click on the card itself still chooses the board`, { timeout: 150000 }, async () => {
        const server = await serve(dir, 0, prefix);
        const page = await openEditor(`http://127.0.0.1:${server.address().port}`, prefix, 1000, 475);
        try {
            await openBoardDialog(page);
            await page.locator(".hardwaredialog .ui.card", { hasText: "Board for Fox:bit" }).locator(".header").click();
            await page.waitForFunction(() => /Fox:bit/.test(document.querySelector("#esp-board-button")?.textContent || ""), null, { timeout: 30000 });
        } finally { await page.context().close(); server.close(); }
    });
}

for (const [label, dir, prefix] of VARIANTS) {
    test(`${label}: the Learn More links of the bundled extensions open the pages on GitHub (also after a search) and do not add the extension`, { timeout: 180000 }, async () => {
        const server = await serve(dir, 0, prefix);
        const page = await openEditor(`http://127.0.0.1:${server.address().port}`, prefix, 1280, 800);
        try {
            await openExtensions(page);
            /** Reads every extension card: its title and the href of its link. */
            const cards = () => page.locator(".common-extension-card").evaluateAll(list => list.map(c => ({ title: c.querySelector(".common-extension-card-title")?.getAttribute("title") || "", href: c.querySelector("a.link-button")?.getAttribute("href") || "" })));
            const check = async step => {
                await page.waitForTimeout(400);
                const list = await cards();
                assert.ok(list.length > 0, `${step}: cards`);
                for (const c of list) {
                    assert.doesNotMatch(c.href, /\/reference\//, `${step}: ${c.title} still links to /reference/`);
                    if (["iot", "pins", "radio", "superbit", "neopixel", "led", "oled"].includes(c.title)) assert.equal(c.href, `${BASE}extensions/${c.title}.md`, `${step}: ${c.title}`);
                }
                return list;
            };
            const first = await check("dialog opened");
            // the help button of the dialog: not /extensions (404), the overview page; a click opens it and adds nothing
            const help = page.locator('a.common-button[title^="Help on"]');
            assert.equal(await help.getAttribute("href"), `${BASE}extensions.md`);
            const helpPopup = page.context().waitForEvent("page");
            await help.click();
            const helpTab = await helpPopup;
            await helpTab.waitForLoadState();
            assert.equal(helpTab.url(), `${BASE}extensions.md`);
            await helpTab.close();
            assert.ok(await page.locator(".common-extension-card").first().isVisible(), "dialog stays open after Help");
            assert.ok(first.some(c => c.title === "superbit") && first.some(c => c.title === "iot"), "bundled cards present");
            await page.locator(".extension-search-header input").fill("pins");
            await page.keyboard.press("Enter");
            await check("after a search");
            await page.locator(".extension-search-header input").fill("");
            await page.keyboard.press("Enter");
            const all = await check("after clearing the search");
            const name = all.find(c => c.title === "superbit") ? "superbit" : all[0].title;
            const labelsBefore = await page.locator(".blocklyTreeLabel").allTextContents();
            const popup = page.context().waitForEvent("page");
            await page.locator(".common-extension-card", { has: page.locator(`.common-extension-card-title[title="${name}"]`) }).locator("a.link-button").click();
            const tab = await popup;
            await tab.waitForLoadState();
            assert.equal(tab.url(), `${BASE}extensions/${name}.md`);
            assert.ok(await page.locator(".common-extension-card").first().isVisible(), "dialog stays open");
            await tab.close();
            await page.keyboard.press("Escape");
            await page.waitForTimeout(800);
            assert.deepEqual(await page.locator(".blocklyTreeLabel").allTextContents(), labelsBefore, "no extension was added");
            assert.deepEqual(page.errors, []);
        } finally { await page.context().close(); server.close(); }
    });
}

// Screenshots of the Extensions dialog (only with ESP_SHOTS): three window sizes, both themes.
for (const [width, height] of SIZES) {
    for (const hc of [false, true]) {
        test(`screenshot of the Extensions dialog, ${width}x${height}${hc ? ", high contrast" : ""}`, { skip: !SHOTS && "set ESP_SHOTS", timeout: 150000 }, async () => {
            const [, dir, prefix] = VARIANTS[0];
            const server = await serve(dir, 0, prefix);
            const page = await openEditor(`http://127.0.0.1:${server.address().port}`, prefix, width, height, { hc });
            try {
                await openExtensions(page);
                await page.waitForTimeout(500);
                await page.screenshot({ path: path.join(SHOTS, `extensions-${width}${hc ? "-hc" : ""}.png`) });
            } finally { await page.context().close(); server.close(); }
        });
    }
}

test("the footer link of Choose your hardware opens the boards overview, and the card texts stay together", { timeout: 150000 }, async () => {
    const [, dir, prefix] = VARIANTS[0];
    const server = await serve(dir, 0, prefix);
    const page = await openEditor(`http://127.0.0.1:${server.address().port}`, prefix, 390, 844);
    try {
        await openBoardDialog(page);
        const footer = page.locator('.hardwaredialog a[href]', { hasText: "Learn more" });
        await footer.scrollIntoViewIfNeeded();
        assert.equal(await footer.getAttribute("href"), `${BASE}boards/README.md`);
        const popup = page.context().waitForEvent("page");
        await footer.click();
        const tab = await popup;
        await tab.waitForLoadState();
        assert.equal(tab.url(), `${BASE}boards/README.md`);
        await tab.close();
        assert.ok(await page.locator(".hardwaredialog .ui.card").first().isVisible(), "dialog stays open");
        // number and unit never end up on different lines: every card text has them joined by a non-breaking space, and no "?"
        for (const text of await page.locator(".hardwaredialog .ui.card .description").allInnerTexts()) {
            assert.doesNotMatch(text, /\d [MK]B/, text);
            assert.doesNotMatch(text, /\?/, text);
        }
    } finally { await page.context().close(); server.close(); }
});
