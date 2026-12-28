// boardcards.test.js - Playwright (Chromium) tests of the "Choose your hardware" dialog (libs/hw---*/pxt.json card.imageUrl).
//
// For every build variant that exists in built/packaged (root build: `npm run build`; GitHub Pages build below the
// sub-path /espblocks-studio/: `npm run build:pages`) and for three window sizes it checks that each board card
//   - really loads its picture (the URL stays below the sub-path, the image decodes, naturalWidth > 0),
//   - shows the whole 4:3 picture (contain, no crop) and
//   - keeps name and description readable (visible, not clipped, not overlapping the picture).
// Needs a build first (serves built/packaged). Set ESP_SHOTS=<dir> to also save screenshots.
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
/** Sub-path of the GitHub Pages build. */
const SUBPATH = "/espblocks-studio";
/** Window sizes in CSS pixels: tablet landscape, full HD desktop, phone. */
const SIZES = [[1000, 475], [1920, 1080], [390, 844]];
/** Card titles of the four boards and the picture file each must show. */
const BOARDS = [["Board for iot:bit", "iotbit"], ["Board for Matrix-bit", "matrixbit"], ["Board for Web-bit V2", "webbitv2"], ["Board for Fox:bit", "foxbit"]];
/** Build variants present on disk: [label, directory, URL prefix]. */
const VARIANTS = [["root build", PACKAGED, ""], ["pages build", path.join(PACKAGED, SUBPATH.slice(1)), SUBPATH]]
    .filter(([, dir]) => fs.existsSync(path.join(dir, "index.html")));

let browser;
test.before(async () => { browser = await chromium.launch(); });
test.after(async () => { await browser.close(); });

/** Opens the editor of the variant in a window and returns the page with the hardware dialog open. */
async function openDialog(baseUrl, prefix, width, height) {
    const page = await browser.newPage({ viewport: { width, height } });
    page.failed = [];
    page.on("response", r => { if (r.status() >= 400 && /boards\//.test(r.url())) page.failed.push(`${r.status()} ${r.url()}`); });
    await page.goto(`${baseUrl}${prefix}/index.html`, { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    await page.locator(".newprojectcard").click();
    await page.waitForSelector("#editortools", { timeout: 20000 });
    await page.waitForTimeout(1500);
    if (await page.locator("#esp-header-menu-button").isVisible()) await page.locator("#esp-header-menu-button").click();
    await page.locator("#esp-board-button").click();
    await page.waitForSelector(".hardwaredialog .ui.card");
    return page;
}

test("there is a build to test", () => { assert.ok(VARIANTS.length > 0, "run npm run build (or build:pages) first"); });

for (const [label, dir, prefix] of VARIANTS) {
    for (const [width, height] of SIZES) {
        test(`${label}, ${width}x${height}: board cards load their pictures and stay readable`, { timeout: 120000 }, async () => {
            const server = await serve(dir, 0, prefix);
            const baseUrl = `http://127.0.0.1:${server.address().port}`;
            const page = await openDialog(baseUrl, prefix, width, height);
            try {
                for (const [title, file] of BOARDS) {
                    const card = page.locator(".hardwaredialog .ui.card", { hasText: title });
                    await card.scrollIntoViewIfNeeded();
                    await page.waitForTimeout(400);                    // PXT loads the picture lazily when the card scrolls into view
                    const info = await card.evaluate(async el => {
                        const image = el.querySelector(".cardimage");
                        const style = getComputedStyle(image);
                        const url = (style.backgroundImage.match(/url\("?(.*?)"?\)/) || [])[1] || "";
                        // decode the very URL the card uses
                        const naturalWidth = url ? await new Promise(res => { const i = new Image(); i.onload = () => res(i.naturalWidth); i.onerror = () => res(0); i.src = url; }) : 0;
                        const r = e => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width, h: b.height }; };
                        const name = el.querySelector(".header"), description = el.querySelector(".description");
                        const content = el.querySelector(".content");
                        return {
                            url, naturalWidth, size: style.backgroundSize, ratio: image.getBoundingClientRect().width / image.getBoundingClientRect().height,
                            card: r(el), image: r(image), name: name && r(name), description: description && r(description),
                            nameText: name && name.innerText.trim(), descriptionText: description && description.innerText.trim(),
                            nameVisible: !!name && getComputedStyle(name).visibility !== "hidden", clipped: content ? content.scrollHeight > content.clientHeight + 1 : true
                        };
                    });
                    const where = `${label} ${width}x${height} ${title}`;
                    assert.match(info.url, new RegExp(`^http://127\\.0\\.0\\.1:\\d+${prefix}/docs/static/boards/${file}\\.jpg$`), `${where}: url ${info.url}`);
                    assert.ok(info.naturalWidth > 0, `${where}: picture did not load`);
                    assert.equal(info.size, "contain", `${where}: picture is cropped (${info.size})`);
                    assert.ok(Math.abs(info.ratio - 4 / 3) < 0.02, `${where}: picture box ratio ${info.ratio}`);
                    assert.ok(info.nameText && info.descriptionText && info.nameVisible, `${where}: name / description missing`);
                    for (const part of [info.name, info.description]) {
                        assert.ok(part.top >= info.image.bottom - 1, `${where}: text overlaps the picture`);
                        assert.ok(part.bottom <= info.card.bottom + 1 && part.left >= info.card.left - 1 && part.right <= info.card.right + 1, `${where}: text sticks out of the card`);
                    }
                    assert.equal(info.clipped, false, `${where}: card content is clipped`);
                    assert.ok(info.card.right <= width && info.card.left >= 0, `${where}: card outside the window`);
                }
                assert.deepEqual(page.failed, []);
                if (SHOTS) { await page.locator(".hardwaredialog .ui.card").first().scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, `cards-${prefix ? "pages" : "root"}-${width}.png`) }); }
            } finally { await page.close(); server.close(); }
        });
    }
}
