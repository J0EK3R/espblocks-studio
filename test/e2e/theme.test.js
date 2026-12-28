// theme.test.js - Playwright (Chromium) tests of the colour themes (pxtarget.json appTheme.defaultColorTheme /
// highContrastColorTheme, theme/color-themes/espblocks-default.json).
//
// Covers: the theme picker offers "Default" and "High Contrast"; high contrast can be switched on AND off, also after a
// reload; a browser whose stored preference is already high contrast (the "colorThemeIds" entry or the old
// "high-contrast" flag) starts in high contrast and can leave it; "Reset" works from high contrast (it used to fail with
// "Unable to reset themes"); and our own header controls stay readable (WCAG contrast >= 4.5) in both themes, in the row
// and in the collapsed "Device" menu. Needs `npm run build` first (serves built/packaged).
// Set ESP_SHOTS=<dir> to also save screenshots.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { chromium } = require("playwright-core");
const { serve } = require("../../scripts/serve-static");

const ROOT = path.resolve(__dirname, "../..");
const SHOTS = process.env.ESP_SHOTS;
/** localStorage keys PXT uses for the stored theme preference (prefix = target id). */
const KEY_THEME = "espblocks/user-pref:colorThemeIds";
const KEY_HC_FLAG = "espblocks/user-pref:high-contrast";
const HC = "pxt-high-contrast";
const DEFAULT = "espblocks-default";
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

/** Opens the editor in a fresh browser context; `storage` is written to localStorage before the page starts. */
async function openEditor(width, height, storage = {}) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    page.errors = [];
    // the picker previews ask for a vendor logo that PXT does not ship (hidden by header-bar.ts); no other request may fail
    page.on("response", r => { if (r.status() >= 400 && !/Microsoft_logo/.test(r.url())) page.errors.push(`HTTP ${r.status()} ${r.url()}`); });
    page.on("console", m => { if (m.type() === "error" && !IGNORED.some(r => r.test(m.text())) && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
    page.on("pageerror", e => { if (!IGNORED.some(r => r.test(e.message))) page.errors.push("pageerror: " + e.message); });
    // only set the preset on the first load of this context, so a reload keeps whatever the app stored itself
    await page.addInitScript(([s, flagKey]) => {
        if (sessionStorage.getItem(flagKey)) return;
        sessionStorage.setItem(flagKey, "1");
        for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v);
    }, [storage, "esp-test-preset"]);
    await gotoEditor(page);
    return page;
}

/** Loads the page and opens a new project so the editor (with its header) is shown. */
async function gotoEditor(page) {
    await page.goto(baseUrl + "/index.html", { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    await page.locator(".newprojectcard").click();
    await page.waitForSelector("#editortools", { timeout: 20000 });
    await page.waitForTimeout(2000);
}

/** Reloads the page and waits for the editor again (the project is kept in the browser storage). */
async function reloadEditor(page) {
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector("#editortools, .newprojectcard", { timeout: 30000 });
    if (await page.locator(".newprojectcard").count()) { await page.locator(".newprojectcard").click(); await page.waitForSelector("#editortools"); }
    await page.waitForTimeout(2000);
}

/** True when the page currently shows the high contrast theme. */
const isHighContrast = page => page.evaluate(() => document.body.classList.contains("high-contrast"));

/** Reads the stored theme id of this target (null when none is stored). */
async function storedTheme(page) {
    const raw = await page.evaluate(k => localStorage.getItem(k), KEY_THEME);
    return raw ? JSON.parse(raw).espblocks ?? null : null;
}

/** Opens the settings menu and the "Choose a Theme" dialog. */
async function openPicker(page) {
    await page.locator("#settings-menuitem").click();
    await page.getByRole("menuitem", { name: "Theme" }).click();
    await page.waitForSelector(`[aria-labelledby="${HC}-title"]`);
}

/** Picks a theme card in the open picker and applies it. */
async function applyTheme(page, id) {
    await page.locator(`[aria-labelledby="${id}-title"]`).click();
    await page.getByRole("button", { name: "Apply" }).click();
    await page.waitForTimeout(1200);
}

/** Resets the themes through the picker and its confirmation dialog; returns the text of the confirmation dialog afterwards. */
async function resetThemes(page) {
    await page.getByRole("button", { name: "Reset", exact: true }).click();
    const dialog = page.locator("[role=dialog]", { hasText: "Reset all themes?" });
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Reset", exact: true }).click();
    await page.waitForTimeout(1500);
    return page.locator("[role=dialog]", { hasText: "Reset all themes?" }).count().then(n => n ? dialog.innerText() : "");
}

/** Contrast ratio (WCAG) of the text colour against the effective background of every readable header control. */
async function contrasts(page) {
    return page.evaluate(() => {
        /** Parses "rgb(a)" into [r, g, b, a]. */
        const parse = c => (c.match(/[\d.]+/g) || [0, 0, 0, 0]).map(Number).concat([1]).slice(0, 4);
        /** Relative luminance of an rgb triple. */
        const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
        /** Effective opaque background: blends the first non-transparent ancestors over white. */
        const bgOf = el => {
            const layers = [];
            for (let e = el; e; e = e.parentElement) {
                const c = parse(getComputedStyle(e).backgroundColor);
                if (c[3] > 0) layers.push(c);
                if (c[3] >= 1) break;
            }
            let out = [255, 255, 255];
            for (const c of layers.reverse()) out = out.map((v, i) => c[i] * c[3] + v * (1 - c[3]));
            return out;
        };
        const targets = {
            "Device button": ".esp-hb-item",
            "Device menu button": "#esp-header-menu-button",
            "version label": "#esp-version",
            "settings icon": "#settings-menuitem",
            "home icon": ".openproject"
        };
        const out = {};
        for (const [name, sel] of Object.entries(targets)) {
            const el = [...document.querySelectorAll(sel)].find(e => e.offsetWidth > 0 && e.offsetHeight > 0);
            if (!el) continue;
            const fg = parse(getComputedStyle(el).color);
            const bg = bgOf(el);
            const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
            out[name] = (a + 0.05) / (b + 0.05);
        }
        // the logo button must have a light background: the logo is dark
        const logo = document.querySelector("#mainmenu .logo-button");
        if (logo) out["logo background"] = (lum(bgOf(logo)) + 0.05) / 0.05;   // against black, the logo is dark
        return out;
    });
}

/** Asserts every readable header control has a contrast of at least 4.5 (3 for the logo) in the current theme. */
async function assertReadable(page, label) {
    const c = await contrasts(page);
    assert.ok(Object.keys(c).length >= 4, `${label}: found only ${Object.keys(c)}`);
    for (const [name, ratio] of Object.entries(c)) assert.ok(ratio >= (name === "logo background" ? 3 : 4.5), `${label}: ${name} contrast ${ratio.toFixed(2)}`);
}

/** Saves a screenshot when ESP_SHOTS is set. */
async function shot(page, name) {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + ".png") });
}

test("the picker offers Default and High Contrast, nothing else", { timeout: 120000 }, async () => {
    const page = await openEditor(1280, 800);
    try {
        assert.equal(await isHighContrast(page), false);
        await openPicker(page);
        assert.deepEqual(await page.locator(".theme-picker-item-name").allInnerTexts(), ["Default", "High Contrast"]);
        await shot(page, "picker-default");
        assert.deepEqual(page.errors, []);
    } finally { await page.context().close(); }
});

test("high contrast switches on and off, also after a reload", { timeout: 180000 }, async () => {
    const page = await openEditor(1280, 800);
    try {
        await openPicker(page);
        await applyTheme(page, HC);
        assert.equal(await isHighContrast(page), true);
        assert.equal(await storedTheme(page), HC);
        await assertReadable(page, "high contrast");
        await shot(page, "editor-hc");
        await reloadEditor(page);
        assert.equal(await isHighContrast(page), true, "stays after reload");
        await openPicker(page);
        await shot(page, "picker-hc");
        await applyTheme(page, DEFAULT);
        assert.equal(await isHighContrast(page), false);
        assert.equal(await storedTheme(page), DEFAULT);
        await assertReadable(page, "default");
        await reloadEditor(page);
        assert.equal(await isHighContrast(page), false, "stays off after reload");
        assert.deepEqual(page.errors, []);
    } finally { await page.context().close(); }
});

test("reset works from high contrast and restores the default theme", { timeout: 180000 }, async () => {
    const page = await openEditor(1280, 800);
    try {
        await openPicker(page);
        await applyTheme(page, HC);
        await openPicker(page);
        const left = await resetThemes(page);
        assert.equal(left, "", `the confirmation dialog stayed open: ${left}`);
        assert.equal(await isHighContrast(page), false);
        await assertReadable(page, "after reset");
        await reloadEditor(page);
        assert.equal(await isHighContrast(page), false, "default after reload");
        assert.deepEqual(page.errors, []);
    } finally { await page.context().close(); }
});

for (const [label, storage] of [
    ["the stored theme id is high contrast (user's tablet)", { [KEY_THEME]: JSON.stringify({ espblocks: HC }) }],
    ["the old high contrast flag is set", { [KEY_HC_FLAG]: "true" }]
]) {
    test(`stored preference: ${label}: starts in high contrast, can leave it, can reset`, { timeout: 240000 }, async () => {
        const page = await openEditor(1280, 800, storage);
        try {
            assert.equal(await isHighContrast(page), true, "starts in high contrast");
            await assertReadable(page, "stored high contrast");
            await openPicker(page);
            await applyTheme(page, DEFAULT);
            assert.equal(await isHighContrast(page), false);
            await reloadEditor(page);
            assert.equal(await isHighContrast(page), false, "default stays after a reload");
            await openPicker(page);
            await applyTheme(page, HC);
            assert.equal(await isHighContrast(page), true);
            await openPicker(page);
            assert.equal(await resetThemes(page), "");
            assert.equal(await isHighContrast(page), false, "reset leaves high contrast");
            await reloadEditor(page);
            assert.equal(await isHighContrast(page), false);
            assert.deepEqual(page.errors, []);
        } finally { await page.context().close(); }
    });
}

test("header controls stay readable in both themes, row and collapsed menu, editor and home page", { timeout: 240000 }, async () => {
    for (const [width, height] of [[1280, 800], [390, 844]]) {
        for (const hc of [false, true]) {
            const page = await openEditor(width, height, hc ? { [KEY_THEME]: JSON.stringify({ espblocks: HC }) } : {});
            try {
                assert.equal(await isHighContrast(page), hc);
                await assertReadable(page, `${width}px ${hc ? "hc" : "default"} editor`);
                if (await page.locator("#esp-header-menu-button").isVisible()) {
                    await page.locator("#esp-header-menu-button").click();
                    const items = await page.evaluate(() => {
                        const el = document.querySelector("#esp-header-items");
                        const cs = getComputedStyle(el);
                        return { bg: cs.backgroundColor, n: el.querySelectorAll(".esp-hb-item").length };
                    });
                    assert.equal(items.bg, "rgb(255, 255, 255)", "the menu panel is white, its buttons have their own dark backgrounds");
                    assert.ok(items.n > 0);
                    await shot(page, `menu-${width}-${hc ? "hc" : "default"}`);
                }
                await shot(page, `editor-${width}-${hc ? "hc" : "default"}`);
                await page.locator('.openproject').click();
                await page.getByText("Skip", { exact: true }).click();   // PXT asks for a project name first
                await page.waitForSelector(".newprojectcard");
                await page.waitForTimeout(800);
                assert.equal(await isHighContrast(page), hc);
                await shot(page, `home-${width}-${hc ? "hc" : "default"}`);
                assert.deepEqual(page.errors, []);
            } finally { await page.context().close(); }
        }
    }
});
