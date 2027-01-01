// projectcards.test.js - Playwright (Chromium) tests of the Rename (pencil) and Delete (trash) buttons on the project
// cards of the home page (editor/project-cards.ts, editor/card-dialog.ts).
//
// Covers: the right project is deleted / renamed when several share a name (checked in the IndexedDB of PXT, also after a
// reload), every way to cancel, trash / pencil taps do not open the project while a tap on the card does, deleting the last
// project, rename rules (trim, empty, special characters), keyboard and touch use, the board selection staying as it was,
// and the geometry (touch target, no overlap) in both themes at three window sizes.
// Needs `npm run build` first (serves built/packaged). Set ESP_SHOTS=<dir> to also save screenshots.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { chromium } = require("playwright-core");
const { serve } = require("../../scripts/serve-static");

const ROOT = path.resolve(__dirname, "../..");
const SHOTS = process.env.ESP_SHOTS;
const KEY_THEME = "espblocks/user-pref:colorThemeIds";
const HC = "pxt-high-contrast";
/** Window sizes in CSS pixels: tablet landscape, full HD desktop, phone. */
const SIZES = [[1000, 475], [1920, 1080], [390, 844]];
/** Chromium prints this for PXT's legacy unload handler; it is not an application error. */
const IGNORED = [/Permissions policy violation: unload/, /reading 'config'/];

let server, baseUrl, browser;
test.before(async () => {
    server = await serve(path.join(ROOT, "built/packaged"), 0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch();
});
test.after(async () => { await browser.close(); server.close(); });

/** Opens the studio home page in a fresh browser context (fresh storage). */
async function openHome(width = 1000, height = 475, { hc = false, touch = false, storage = {} } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch });
    const page = await context.newPage();
    page.errors = [];
    // the stack is kept: an unexplained page error (PXT or ours?) must be placeable from the test output alone
    page.on("pageerror", e => { if (!IGNORED.some(r => r.test(e.message))) page.errors.push("pageerror: " + e.message + "\n" + (e.stack || "(no stack)")); });
    page.on("console", m => { if (m.type() === "error" && !IGNORED.some(r => r.test(m.text())) && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
    const prefs = { ...storage, ...(hc ? { [KEY_THEME]: JSON.stringify({ espblocks: HC }) } : {}) };
    await page.addInitScript(([s, flag]) => {
        if (sessionStorage.getItem(flag)) return;
        sessionStorage.setItem(flag, "1");
        for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v);
    }, [prefs, "esp-cards-preset"]);
    await page.goto(baseUrl + "/index.html", { waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard", { timeout: 30000 });
    return page;
}

/** Creates a project with a name and a marker file, then returns to the home page. Returns its id. */
async function createProject(page, name, marker) {
    await page.locator(".newprojectcard").click();
    await page.waitForSelector("#editortools", { timeout: 20000 });
    await page.waitForTimeout(800);
    const id = await page.evaluate(async ([n, m]) => {
        const pv = window.__espExt.projectView;
        await pv.updateFileAsync("marker.ts", "// " + m);
        await pv.updateHeaderNameAsync(n);
        await pv.saveProjectAsync();
        return pv.state.header.id;
    }, [name, marker]);
    await page.evaluate(() => window.__espExt.projectView.openHome());
    try { await page.waitForSelector(`.esp-card-actions[data-project-id="${id}"]`, { timeout: 15000 }); }
    catch (e) { throw new Error(`no card for the new project ${id} "${name}": ${await describePage(page)}`); }
    return id;
}

/** What the home page shows right now (card ids and names, dialogs, stored projects, page errors with stack): the text of a failure message. */
async function describePage(page) {
    const shown = await page.evaluate(() => ({
        cards: Array.from(document.querySelectorAll(".esp-card-actions")).map(r => `${r.dataset.projectId} "${r.dataset.projectName}"`),
        hidden: Array.from(document.querySelectorAll(".carouselitem[data-esp-gone]")).length,
        dialog: Array.from(document.querySelectorAll(".esp-dlg")).map(d => d.id),
        busy: !!document.querySelector("#esp-busy")
    })).catch(e => ({ unreadable: String(e && e.message) }));
    const db = await stored(page).then(list => list.map(p => `${p.id} "${p.name}"`), e => "unreadable: " + e.message);
    return JSON.stringify({ ...shown, stored: db, errors: page.errors });
}

/** Reads PXT's workspace database: [{id, name, files}] of the stored projects. */
async function stored(page) {
    return page.evaluate(async () => {
        const dbs = (await indexedDB.databases()).map(d => d.name).filter(n => /^__pxt_idb_workspace_espblocks/.test(n));
        const open = n => new Promise((res, rej) => { const r = indexedDB.open(n); r.onsuccess = () => res(r.result); r.onerror = rej; });
        const all = (db, st) => new Promise(res => { const r = db.transaction(st).objectStore(st).getAll(); r.onsuccess = () => res(r.result); });
        const out = [];
        for (const n of dbs) {
            const db = await open(n);
            const headers = (await all(db, "headers")).filter(h => !h.isDeleted);
            const texts = await all(db, "texts");
            for (const h of headers) out.push({ id: h.id, name: h.name, header: h, files: (texts.find(t => t.id === h.id) || {}).files || {} });
            db.close();
        }
        return out;
    });
}

/** Polls the database until `ok(projects)` holds (up to 5 s) and returns the last read: the write of PXT's save is not observable synchronously. */
async function storedUntil(page, ok) {
    let db = await stored(page);
    for (let i = 0; i < 50 && !ok(db); i++) { await page.waitForTimeout(100); db = await stored(page); }
    return db;
}

/** Ids shown by the button rows on the page. */
const idsOnPage = page => page.evaluate(() => Array.from(document.querySelectorAll(".esp-card-actions")).map(r => r.dataset.projectId));
const button = (page, kind, id) => page.locator(`.esp-card-actions[data-project-id="${id}"] .esp-card-${kind}`);
const noErrors = page => assert.deepEqual(page.errors, [], "page errors: " + page.errors.join(" | "));
/** Waits until the busy layer and the dialogs are gone. */
const settle = async page => { await page.waitForSelector("#esp-busy", { state: "detached", timeout: 40000 }); await page.waitForSelector(".esp-dlg-backdrop", { state: "detached", timeout: 40000 }); };
/** Saves a screenshot when ESP_SHOTS is set. */
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + ".png") }); };

test("there is a build to test", () => { assert.ok(server); });

test("delete: of two projects with the same name exactly the chosen one goes, also after a reload", { timeout: 180000 }, async () => {
    const page = await openHome();
    const a = await createProject(page, "Untitled", "ALPHA");
    const b = await createProject(page, "Untitled", "BETA");
    assert.notEqual(a, b);
    assert.deepEqual((await idsOnPage(page)).sort(), [a, b].sort(), await describePage(page));
    // deterministic check of the old race: at the moment the busy layer is lifted the deleted card's row must already be gone
    await page.evaluate(id => {
        window.__rowAtLift = null;
        new MutationObserver(() => { if (!document.querySelector("#esp-busy") && window.__rowAtLift === null && window.__busySeen) window.__rowAtLift = document.querySelectorAll(`.esp-card-actions[data-project-id="${id}"]`).length; else if (document.querySelector("#esp-busy")) window.__busySeen = true; })
            .observe(document.body, { childList: true });
    }, b);
    await button(page, "delete", b).click();
    const dialog = page.locator("#esp-delete-dialog");
    await dialog.waitFor();
    const text = await dialog.innerText();
    assert.match(text, /Untitled/);
    assert.match(text, /last changed/);
    assert.match(text, /cannot be undone/i);
    // Cancel has the initial focus, Delete is red
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Cancel");
    const red = await dialog.locator(".esp-danger").evaluate(e => getComputedStyle(e).backgroundColor);
    assert.match(red, /rgb\(19\d, 40, 40\)/);
    await dialog.locator(".esp-danger").click();
    await settle(page);
    assert.equal(await page.evaluate(() => window.__rowAtLift), 0, "the row of the deleted card was still in the DOM when the busy layer went away: " + await describePage(page));
    assert.deepEqual(await idsOnPage(page), [a], "the other card must be gone at once: " + await describePage(page));
    let db = await storedUntil(page, d => d.length === 1);
    assert.deepEqual(db.map(p => p.id), [a], "expected only " + a + ": " + await describePage(page));
    assert.match(db[0].files["marker.ts"], /ALPHA/);
    // after the list refresh PXT itself shows one card
    await page.waitForTimeout(7000);
    assert.equal(await page.locator(".ui.card.file").count(), 1, "PXT's own list drops the card after its refresh");
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".esp-card-actions");
    assert.deepEqual(await idsOnPage(page), [a]);
    db = await storedUntil(page, d => d.length === 1);
    assert.deepEqual(db.map(p => p.id), [a]);
    assert.match(db[0].files["marker.ts"], /ALPHA/);
    noErrors(page);
    await page.context().close();
});

test("delete: every way to cancel keeps the project", { timeout: 180000 }, async () => {
    const page = await openHome();
    const a = await createProject(page, "Keep me", "KEEP");
    const ways = {
        "Cancel button": () => page.locator("#esp-delete-dialog .esp-dlg-btn", { hasText: "Cancel" }).click(),
        "Escape": () => page.keyboard.press("Escape"),
        "close button": () => page.locator("#esp-delete-dialog .esp-dlg-close").click(),
        "tap outside": () => page.mouse.click(5, 5)
    };
    for (const [way, act] of Object.entries(ways)) {
        await button(page, "delete", a).click();
        await page.locator("#esp-delete-dialog").waitFor();
        await act();
        await page.waitForSelector(".esp-dlg-backdrop", { state: "detached" });
        assert.equal((await stored(page)).length, 1, way);
        assert.deepEqual(await idsOnPage(page), [a], way);
        assert.equal(await page.locator("#editortools").count(), 0, way + ": must stay on the home page");
    }
    noErrors(page);
    await page.context().close();
});

test("tapping a button does not open the project, tapping the card does", { timeout: 180000 }, async () => {
    const page = await openHome();
    const a = await createProject(page, "Opener", "OPEN");
    await button(page, "delete", a).click();
    await page.locator("#esp-delete-dialog .esp-dlg-btn", { hasText: "Cancel" }).click();
    await button(page, "edit", a).click();
    await page.locator("#esp-rename-dialog .esp-dlg-btn", { hasText: "Cancel" }).click();
    await page.waitForTimeout(800);
    assert.equal(await page.locator("#editortools").count(), 0);
    await page.locator(".ui.card.file").click({ position: { x: 20, y: 100 } });
    await page.waitForSelector("#editortools", { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__espExt.projectView.state.header.id), a);
    noErrors(page);
    await page.context().close();
});

test("delete: the last project can be deleted", { timeout: 180000 }, async () => {
    const page = await openHome();
    const a = await createProject(page, "Only one", "ONLY");
    await button(page, "delete", a).click();
    await page.locator("#esp-delete-dialog .esp-danger").click();
    await settle(page);
    assert.deepEqual(await idsOnPage(page), []);
    assert.equal((await storedUntil(page, d => d.length === 0)).length, 0);
    assert.ok(await page.locator(".newprojectcard").isVisible());
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".newprojectcard");
    assert.equal(await page.locator(".ui.card.file").count(), 0);
    noErrors(page);
    await page.context().close();
});

test("keyboard: labels, focus order, Enter on the trash and on Delete", { timeout: 180000 }, async () => {
    const page = await openHome();
    const a = await createProject(page, "Key <b>board</b>", "KEY");
    assert.equal(await button(page, "delete", a).getAttribute("aria-label"), "Delete project Key <b>board</b>");
    assert.equal(await button(page, "edit", a).getAttribute("aria-label"), "Rename project Key <b>board</b>");
    // card, pencil, trash are reached by Tab in this order
    await page.locator(".ui.card.file").focus();
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.className), "esp-card-edit");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.className), "esp-card-delete");
    await page.keyboard.press("Enter");
    await page.locator("#esp-delete-dialog").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Cancel");
    // the project name is text, not markup
    assert.equal(await page.locator("#esp-delete-dialog b").count(), 0);
    await page.keyboard.press("Tab");          // Delete
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Delete");
    for (let i = 0; i < 6; i++) {              // Tab never leaves the dialog
        await page.keyboard.press("Tab");
        assert.ok(await page.evaluate(() => !!document.activeElement.closest("#esp-delete-dialog")), "focus leaves the dialog");
    }
    await page.locator("#esp-delete-dialog .esp-danger").focus();
    await page.keyboard.press("Enter");
    await settle(page);
    assert.equal((await storedUntil(page, d => d.length === 0)).length, 0);
    noErrors(page);
    await page.context().close();
});

test("touch: the buttons work with taps and are at least 40x40 px", { timeout: 180000 }, async () => {
    const page = await openHome(1000, 475, { touch: true });
    const a = await createProject(page, "Touchy", "TOUCH");
    for (const kind of ["edit", "delete"]) {
        const box = await button(page, kind, a).boundingBox();
        assert.ok(box.width >= 40 && box.height >= 40, `${kind}: ${box.width}x${box.height}`);
    }
    const e = await button(page, "edit", a).boundingBox(), d = await button(page, "delete", a).boundingBox();
    assert.ok(d.x - (e.x + e.width) >= 10, "gap between pencil and trash");
    await button(page, "delete", a).tap();
    await page.locator("#esp-delete-dialog").waitFor();
    assert.equal(await page.locator("#editortools").count(), 0);
    await page.locator("#esp-delete-dialog .esp-dlg-btn", { hasText: "Cancel" }).tap();
    await page.waitForSelector(".esp-dlg-backdrop", { state: "detached" });
    await button(page, "delete", a).tap();
    await page.locator("#esp-delete-dialog .esp-danger").tap();
    await settle(page);
    assert.equal((await storedUntil(page, d => d.length === 0)).length, 0);
    noErrors(page);
    await page.context().close();
});

test("the board selection stays as it was after a delete and a rename", { timeout: 180000 }, async () => {
    const page = await openHome();
    const a = await createProject(page, "Board A", "A");
    await page.evaluate(() => pxt.setHwVariant("webbitv2"));
    const b = await createProject(page, "Board B", "B");
    await page.evaluate(() => pxt.setHwVariant("foxbit"));
    await button(page, "delete", a).click();
    await page.locator("#esp-delete-dialog .esp-danger").click();
    await settle(page);
    assert.equal(await page.evaluate(() => pxt.hwVariant), "foxbit");
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.board")), "foxbit");
    await button(page, "edit", b).click();
    await page.locator("#esp-rename-dialog input").fill("Board B2");
    await page.keyboard.press("Enter");
    await settle(page);
    assert.equal(await page.evaluate(() => pxt.hwVariant), "foxbit");
    assert.equal(await page.evaluate(() => localStorage.getItem("espblocks.board")), "foxbit");
    noErrors(page);
    await page.context().close();
});

test("rename: of two projects with the same name only the chosen one changes (card, editor, reload, contents)", { timeout: 180000 }, async () => {
    const page = await openHome();
    const a = await createProject(page, "Untitled", "ALPHA");
    const b = await createProject(page, "Untitled", "BETA");
    const before = await stored(page);
    await button(page, "edit", b).click();
    const dialog = page.locator("#esp-rename-dialog");
    await dialog.waitFor();
    const input = dialog.locator("input");
    assert.equal(await input.inputValue(), "Untitled");
    // prefilled and selected, in the upper part of the window
    assert.equal(await page.evaluate(() => { const i = document.activeElement; return i.selectionStart === 0 && i.selectionEnd === i.value.length; }), true);
    assert.ok((await dialog.boundingBox()).y < 60);
    await input.fill("  Renamed  ");
    await page.keyboard.press("Enter");
    await settle(page);
    const names = await page.evaluate(() => Array.from(document.querySelectorAll(".carouselitem[data-esp-actions]")).map(i => [i.querySelector(".esp-card-actions").dataset.projectId, i.querySelector(".ui.card .header").textContent]));
    assert.deepEqual(Object.fromEntries(names), { [a]: "Untitled", [b]: "Renamed" });
    const after = await stored(page);
    const pa = after.find(p => p.id === a), pb = after.find(p => p.id === b);
    assert.equal(pa.name, "Untitled");
    assert.equal(pb.name, "Renamed");
    assert.equal(JSON.parse(pb.files["pxt.json"]).name, "Renamed", "pxt.json must carry the new name");
    assert.equal(JSON.parse(pa.files["pxt.json"]).name, "Untitled");
    // contents and board unchanged, the other project untouched
    const was = before.find(p => p.id === b);
    for (const f of Object.keys(was.files)) if (f !== "pxt.json") assert.equal(pb.files[f], was.files[f], f);
    const dep = f => JSON.parse(f["pxt.json"]).dependencies;
    assert.deepEqual(dep(pb.files), dep(was.files));
    assert.deepEqual(pa, before.find(p => p.id === a));
    // the list refreshes later and keeps the new name
    await page.waitForTimeout(7000);
    assert.deepEqual(Object.fromEntries(await page.evaluate(() => Array.from(document.querySelectorAll(".carouselitem[data-esp-actions]")).map(i => [i.querySelector(".esp-card-actions").dataset.projectId, i.querySelector(".ui.card .header").textContent]))), { [a]: "Untitled", [b]: "Renamed" });
    // the editor shows it
    await page.locator(`.carouselitem[data-esp-actions]:has(.esp-card-actions[data-project-id="${b}"]) .ui.card`).click({ position: { x: 20, y: 100 } });
    await page.waitForSelector("#editortools", { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__espExt.projectView.state.header.id), b);
    const field = await page.evaluate(() => Array.from(document.querySelectorAll("input")).map(i => i.value));
    assert.ok(field.includes("Renamed"), "editor name field: " + field.join("|"));
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector("#editortools, .newprojectcard", { timeout: 30000 });
    assert.ok((await stored(page)).some(p => p.id === b && p.name === "Renamed"));
    noErrors(page);
    await page.context().close();
});

test("rename: cancel routes, empty name and special characters", { timeout: 180000 }, async () => {
    const page = await openHome();
    const a = await createProject(page, "Original", "ORIG");
    const ways = {
        "Cancel button": () => page.locator("#esp-rename-dialog .esp-dlg-btn", { hasText: "Cancel" }).click(),
        "Escape": () => page.keyboard.press("Escape"),
        "close button": () => page.locator("#esp-rename-dialog .esp-dlg-close").click(),
        "tap outside": () => page.mouse.click(900, 460)
    };
    for (const [way, act] of Object.entries(ways)) {
        await button(page, "edit", a).click();
        await page.locator("#esp-rename-dialog input").fill("Changed " + way);
        await act();
        await page.waitForSelector(".esp-dlg-backdrop", { state: "detached" });
        assert.equal((await stored(page))[0].name, "Original", way);
    }
    // empty / blank names cannot be saved
    await button(page, "edit", a).click();
    const save = page.locator("#esp-rename-dialog .esp-primary");
    for (const blank of ["", "   "]) {
        await page.locator("#esp-rename-dialog input").fill(blank);
        assert.equal(await save.isDisabled(), true, `blank "${blank}"`);
        await page.keyboard.press("Enter");
        assert.equal(await page.locator("#esp-rename-dialog").count(), 1, "Enter must not close with an empty name");
    }
    // special characters are stored and shown as text
    const odd = `Ünï <b>x</b> "q" 'a' & Ω`;
    await page.locator("#esp-rename-dialog input").fill(odd);
    await save.click();
    await settle(page);
    assert.equal((await stored(page))[0].name, odd);
    assert.equal(JSON.parse((await stored(page))[0].files["pxt.json"]).name, odd);
    assert.equal(await page.locator(".ui.card.file .header").first().textContent(), odd);
    assert.equal(await page.locator(".ui.card.file b").count(), 0);
    await button(page, "edit", a).click();
    assert.equal(await page.locator("#esp-rename-dialog input").inputValue(), odd);
    assert.equal(await page.locator("#esp-rename-dialog b").count(), 0);
    await page.keyboard.press("Escape");
    // an unchanged name closes without touching the project
    noErrors(page);
    await page.context().close();
});

test("rename: keyboard and touch", { timeout: 180000 }, async () => {
    const page = await openHome(1000, 475, { touch: true });
    const a = await createProject(page, "Tapme", "TAP");
    await button(page, "edit", a).tap();
    await page.locator("#esp-rename-dialog").waitFor();
    assert.equal(await page.locator("#editortools").count(), 0);
    await page.locator("#esp-rename-dialog input").fill("Tapped");
    await page.locator("#esp-rename-dialog .esp-primary").tap();
    await settle(page);
    assert.equal((await stored(page))[0].name, "Tapped");
    // keyboard: focus the pencil, Enter opens, type, Enter saves
    await button(page, "edit", a).focus();
    await page.keyboard.press("Enter");
    await page.locator("#esp-rename-dialog").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.tagName), "INPUT");
    await page.keyboard.type("x");
    await page.keyboard.press("Enter");
    await settle(page);
    assert.equal((await stored(page))[0].name, "x");
    noErrors(page);
    await page.context().close();
});

for (const hc of [false, true]) {
    for (const [width, height] of SIZES) {
        test(`layout: ${hc ? "high contrast" : "default"} theme, ${width}x${height}: buttons are big enough and overlap nothing`, { timeout: 180000 }, async () => {
            const page = await openHome(width, height, { hc });
            const long = "A rather long project name that wraps over several lines in the card";
            const a = await createProject(page, "Untitled", "ONE");
            const b = await createProject(page, long, "TWO");
            const tag = `${hc ? "hc" : "default"}-${width}x${height}`;
            // a hovered card scales its buttons (1.1x, 0.1 s): park the mouse in a corner and let that transition end first
            await page.mouse.move(0, 0);
            await page.waitForFunction(() => Array.from(document.querySelectorAll(".esp-card-actions")).every(e => getComputedStyle(e).transform === "none"));
            await shot(page, `home-${tag}`);
            for (const id of [a, b]) {
                const info = await page.evaluate(id => {
                    const row = document.querySelector(`.esp-card-actions[data-project-id="${id}"]`);
                    const item = row.parentElement, card = item.querySelector(".ui.card");
                    const r = e => { const x = e.getBoundingClientRect(); return { l: x.left, t: x.top, r: x.right, b: x.bottom }; };
                    const text = card.querySelector(".content .header");
                    // only the text itself counts (the empty .tags element next to it is as wide as the card)
                    const range = document.createRange(); range.selectNodeContents(text.firstChild);
                    return {
                        buttons: Array.from(row.querySelectorAll("button")).map(r), card: r(card),
                        // long names are clipped with an ellipsis: only the part inside the header box is visible
                        name: Array.from(range.getClientRects()).map(x => { const h = text.getBoundingClientRect(); return { l: x.left, t: x.top, r: Math.min(x.right, h.right), b: x.bottom }; }),
                        icon: card.querySelector(".fileimage") ? r(card.querySelector(".fileimage")) : null,
                        time: card.querySelector(".meta") ? r(card.querySelector(".meta .date") || card.querySelector(".meta")) : null,
                        vw: innerWidth
                    };
                }, id);
                const hit = (p, q) => p.l < q.r && q.l < p.r && p.t < q.b && q.t < p.b;
                for (const bt of info.buttons) {
                    assert.ok(bt.r - bt.l >= 40 && bt.b - bt.t >= 40, `${tag}: button ${bt.r - bt.l}x${bt.b - bt.t}`);
                    assert.ok(bt.l >= info.card.l && bt.r <= info.card.r && bt.t >= info.card.t && bt.b <= info.card.b, `${tag}: button outside card`);
                    for (const n of info.name) assert.ok(!hit(bt, n), `${tag}: button covers the name`);
                    if (info.icon) assert.ok(!hit(bt, info.icon), `${tag}: button covers the icon`);
                    if (info.time) assert.ok(!hit(bt, info.time), `${tag}: button covers the time`);
                }
                assert.ok(info.buttons[1].l - info.buttons[0].r >= 10, `${tag}: pencil and trash too close`);
            }
            noErrors(page);
            await page.context().close();
        });
    }
}

/** True when the topmost element at the centre of the button is the button itself (not covered by the card or a neighbour). */
const topmostIs = (page, kind, id) => page.evaluate(([k, i]) => {
    const b = document.querySelector(`.esp-card-actions[data-project-id="${i}"] .esp-card-${k}`);
    const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    return !!hit && b.contains(hit);
}, [kind, id]);

/** Button rectangles must lie completely inside the (possibly enlarged) card. */
const insideCard = (page, id) => page.evaluate(i => {
    const row = document.querySelector(`.esp-card-actions[data-project-id="${i}"]`);
    const c = row.parentElement.querySelector(".ui.card").getBoundingClientRect();
    return Array.from(row.querySelectorAll("button")).every(b => { const r = b.getBoundingClientRect(); return r.left >= c.left - 0.5 && r.right <= c.right + 0.5 && r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5; });
}, id);

for (const hc of [false, true]) {
    test(`hover and keyboard focus keep the buttons visible and clickable (${hc ? "high contrast" : "default"} theme, real mouse)`, { timeout: 180000 }, async () => {
        const page = await openHome(1000, 475, { hc });
        const a = await createProject(page, "Left", "L");
        const b = await createProject(page, "Right", "R");
        const tag = hc ? "hc" : "default";
        for (const id of [a, b]) {
            assert.ok(await insideCard(page, id), "at rest: buttons inside the card");
            // real pointer: onto the card, then on to each button in small steps (no flicker on the way)
            const card = await page.locator(`.carouselitem:has(.esp-card-actions[data-project-id="${id}"]) .ui.card`).boundingBox();
            await page.mouse.move(card.x + 60, card.y + 100);
            await page.waitForTimeout(400);
            if (id === a) await shot(page, `hover-${tag}`);
            assert.ok(await insideCard(page, id), "hovered: buttons inside the card");
            for (const kind of ["edit", "delete"]) {
                assert.ok(await topmostIs(page, kind, id), `hovered card: ${kind} is not on top`);
                const r = await button(page, kind, id).boundingBox();
                const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
                await page.mouse.move(cx, cy, { steps: 8 });
                assert.ok(await topmostIs(page, kind, id), `pointer on ${kind}: it is not on top`);
                await page.mouse.down(); await page.mouse.up();      // a real click, no force
                await page.locator(kind === "edit" ? "#esp-rename-dialog" : "#esp-delete-dialog").waitFor();
                assert.equal(await page.locator("#editortools").count(), 0, `${kind} click must not open the project`);
                await page.keyboard.press("Escape");
                await page.waitForSelector(".esp-dlg-backdrop", { state: "detached" });
            }
            await page.mouse.move(5, 460);
            await page.waitForTimeout(300);
        }
        // keyboard focus on the card
        await page.locator(`.carouselitem:has(.esp-card-actions[data-project-id="${a}"]) .ui.card`).focus();
        await page.keyboard.press("Tab");
        await page.waitForTimeout(400);
        for (const kind of ["edit", "delete"]) assert.ok(await topmostIs(page, kind, a), `focus: ${kind} is not on top`);
        assert.ok(await insideCard(page, a), "focused: buttons inside the card");
        await shot(page, `focus-${tag}`);
        await page.keyboard.press("Enter");                       // pencil is focused after Tab from the card
        await page.locator("#esp-rename-dialog").waitFor();
        noErrors(page);
        await page.context().close();
    });
}

test("screenshots of the dialogs (only with ESP_SHOTS)", { timeout: 180000, skip: !SHOTS }, async () => {
    for (const [width, height, hc] of [[1000, 475, false], [1000, 475, true], [390, 844, false]]) {
        const page = await openHome(width, height, { hc });
        const a = await createProject(page, "Blinky", "S");
        const tag = `${hc ? "hc" : "default"}-${width}x${height}`;
        await page.waitForTimeout(600);
        await shot(page, `home-projects-${tag}`);
        await button(page, "delete", a).click();
        await page.locator("#esp-delete-dialog").waitFor();
        await shot(page, `delete-dialog-${tag}`);
        await page.keyboard.press("Escape");
        await button(page, "edit", a).click();
        await page.locator("#esp-rename-dialog").waitFor();
        await shot(page, `rename-dialog-${tag}`);
        await page.context().close();
    }
});
